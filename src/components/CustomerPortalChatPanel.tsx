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
  client: SupabaseClient;
  token: string;
  portal: CustomerPortalInfo;
  active: boolean;
  onReloadPortal: () => void;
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
  client,
  token,
  portal,
  active,
  onReloadPortal,
}: CustomerPortalChatPanelProps) {
  const rooms = portal.chatRooms;
  const [selectedRoomId, setSelectedRoomId] = useState<string>(() => rooms[0]?.roomId ?? '');

  useEffect(() => {
    if (!rooms.length) {
      setSelectedRoomId('');
      return;
    }
    if (!rooms.some(room => room.roomId === selectedRoomId)) {
      setSelectedRoomId(rooms[0]!.roomId);
    }
  }, [rooms, selectedRoomId]);

  const currentRoom = useMemo(
    () => rooms.find(room => room.roomId === selectedRoomId) ?? rooms[0],
    [rooms, selectedRoomId],
  );

  if (!rooms.length || !currentRoom) {
    return (
      <section className="portal-chat portal-chat--empty" aria-label="现场聊天">
        <MessageSquare size={22} aria-hidden="true" />
        <p>当前未授权任何现场聊天室。</p>
      </section>
    );
  }

  return (
    <section className="portal-chat" aria-label="现场聊天" data-ui-scene="crisp">
      <div className="portal-chat__rooms" role="tablist" aria-label="已授权聊天室">
        {rooms.map(room => {
          const selected = room.roomId === currentRoom.roomId;
          const writable = room.permission === 'write';
          return (
            <button
              key={room.roomId}
              type="button"
              role="tab"
              aria-selected={selected}
              className="portal-chat__room-pill"
              data-selected={selected || undefined}
              data-permission={room.permission}
              onClick={() => setSelectedRoomId(room.roomId)}
            >
              <span className="portal-chat__room-kind">{roomKindLabel(room)}</span>
              <span className="portal-chat__room-label">{room.label}</span>
              <span className="portal-chat__room-perm" data-permission={room.permission}>
                {writable ? '可发言' : '仅查看'}
              </span>
            </button>
          );
        })}
      </div>

      <PortalChatRoomView
        key={currentRoom.roomId}
        client={client}
        token={token}
        portal={portal}
        room={currentRoom}
        active={active}
        onReloadPortal={onReloadPortal}
      />
    </section>
  );
}

function PortalChatRoomView({
  client,
  token,
  portal,
  room,
  active,
  onReloadPortal,
}: {
  client: SupabaseClient;
  token: string;
  portal: CustomerPortalInfo;
  room: CustomerPortalAuthorizedChatRoom;
  active: boolean;
  onReloadPortal: () => void;
}) {
  const [messages, setMessages] = useState<CustomerPortalChatMessage[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'offline' | 'denied'>('loading');
  const [syncError, setSyncError] = useState('');
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [retryAvailable, setRetryAvailable] = useState(false);

  const transcriptRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const sessionRef = useRef<AbortController | null>(null);
  const refreshRef = useRef<() => void>(() => {});
  const onReloadRef = useRef(onReloadPortal);
  onReloadRef.current = onReloadPortal;

  const followEndRef = useRef(true);
  const restoreScrollRef = useRef<number | null>(null);
  const composingRef = useRef(false);
  const attemptRef = useRef<{ roomId: string; body: string; operationId: string } | null>(null);

  const trimmedCustomerName = portal.customerName.trim();
  const canWritePermission = room.permission === 'write';
  const eventClosed = portal.eventClosed;
  const missingCustomerName = canWritePermission && !eventClosed && !portal.hasValidCustomerName;
  const canSendNow = Boolean(room.canSend && canWritePermission && !eventClosed && portal.hasValidCustomerName && status !== 'denied');

  useEffect(() => {
    const controller = new AbortController();
    sessionRef.current = controller;
    let cursor: string | undefined;
    let initial = true;
    let syncing = false;
    let queued = false;
    let denied = false;

    async function sync() {
      if (controller.signal.aborted || denied) return;
      if (syncing) {
        queued = true;
        return;
      }
      syncing = true;
      try {
        let page = await loadCustomerPortalChatMessages(
          client,
          token,
          room.roomId,
          cursor ? { after: cursor } : {},
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setMessages(current => mergePortalChatMessages(current, page));
        const wasInitial = initial;
        if (wasInitial) {
          setHasOlder(page.length === CHAT_PAGE_SIZE);
          initial = false;
        }
        if (page.length) {
          cursor = page[page.length - 1]!.sequence;
        } else if (wasInitial) {
          cursor = '0';
        }
        while (!wasInitial && page.length === CHAT_PAGE_SIZE && cursor) {
          page = await loadCustomerPortalChatMessages(
            client,
            token,
            room.roomId,
            { after: cursor },
            controller.signal,
          );
          if (controller.signal.aborted) return;
          setMessages(current => mergePortalChatMessages(current, page));
          if (page.length) cursor = page[page.length - 1]!.sequence;
        }
        setStatus('ready');
        setSyncError('');
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof CustomerPortalAccessError) {
          denied = true;
          setStatus('denied');
          setSyncError(cause.message);
          onReloadRef.current();
          return;
        }
        setStatus(previous => (previous === 'ready' ? 'offline' : 'offline'));
        setSyncError(cause instanceof Error ? cause.message : '暂时无法同步聊天记录，请稍后重试。');
      } finally {
        syncing = false;
        if (queued && !controller.signal.aborted && !denied) {
          queued = false;
          void sync();
        }
      }
    }

    refreshRef.current = () => {
      void sync();
    };

    const onVisible = () => {
      if (active && document.visibilityState === 'visible') void sync();
    };
    const onOnline = () => {
      if (active) void sync();
    };

    if (active) void sync();
    const timer = window.setInterval(() => {
      if (active && document.visibilityState === 'visible') void sync();
    }, CHAT_POLL_MS);
    window.addEventListener('focus', onVisible);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      controller.abort();
      refreshRef.current = () => {};
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [client, token, room.roomId, active]);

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
    const signal = sessionRef.current?.signal;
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
        setStatus('denied');
        onReloadRef.current();
      }
      setSyncError(cause instanceof Error ? cause.message : '暂时无法读取较早消息，请稍后重试。');
    } finally {
      if (!signal?.aborted) setLoadingOlder(false);
    }
  }, [client, token, room.roomId, loadingOlder, messages, status]);

  const submitMessage = useCallback(
    async (bodyText: string) => {
      if (!canSendNow || sending) return;
      const trimmed = bodyText.trim();
      if (!trimmed) return;
      if ([...trimmed].length > MAX_CHAT_BODY) {
        setSendError(`消息最多 ${MAX_CHAT_BODY} 个字符。`);
        return;
      }

      const opId =
        attemptRef.current && attemptRef.current.roomId === room.roomId && attemptRef.current.body === trimmed
          ? attemptRef.current.operationId
          : operationId();
      attemptRef.current = { roomId: room.roomId, body: trimmed, operationId: opId };

      setSending(true);
      setSendError('');
      setRetryAvailable(false);
      const signal = sessionRef.current?.signal;
      try {
        const sent = await sendCustomerPortalChatMessage(
          client,
          token,
          { roomId: room.roomId, operationId: opId, body: trimmed },
          signal,
        );
        if (signal?.aborted) return;
        attemptRef.current = null;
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
          setRetryAvailable(false);
          if (cause instanceof CustomerPortalAccessError) {
            setStatus('denied');
          }
          onReloadRef.current();
        } else {
          setRetryAvailable(true);
        }
        setSendError(cause instanceof Error ? cause.message : '消息发送未确认，请重试。');
      } finally {
        if (!signal?.aborted) setSending(false);
      }
    },
    [canSendNow, sending, room.roomId, client, token],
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

  const draftLength = [...draft].length;

  return (
    <div className="portal-chat__shell">
      <header className="portal-chat__header">
        <div className="portal-chat__header-main">
          <strong>{room.label}</strong>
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
          scene="crisp"
          disabled={status === 'loading'}
          onClick={() => refreshRef.current()}
        >
          <RotateCw size={13} aria-hidden="true" />
          刷新
        </Button>
      </header>

      {syncError && (
        <div className="portal-chat__alert" data-tone={status === 'denied' ? 'danger' : 'warn'} role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{syncError}</span>
          <Button variant="ghost" size="sm" scene="crisp" onClick={() => refreshRef.current()}>
            重试
          </Button>
        </div>
      )}

      <div
        ref={transcriptRef}
        className="portal-chat__transcript"
        role="log"
        aria-label={`${room.label} 消息记录`}
        aria-live="polite"
        onScroll={event => {
          if (active && event.currentTarget.clientHeight > 0) {
            followEndRef.current = fieldChatAtEnd(event.currentTarget);
          }
        }}
      >
        {hasOlder && (
          <div className="portal-chat__older-wrap">
            <Button
              variant="ghost"
              size="sm"
              scene="crisp"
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
              const displayBody = fieldChatBoothPlainText(message.body);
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
                      {displayBody && <p>{displayBody}</p>}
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
              <Button type="button" variant="primary" size="md" scene="crisp" disabled>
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
                    scene="crisp"
                    disabled={sending}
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
                maxLength={MAX_CHAT_BODY}
                value={draft}
                disabled={!canSendNow || sending}
                aria-label="发送现场消息"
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
                scene="crisp"
                loading={sending}
                disabled={!canSendNow || sending || !draft.trim()}
              >
                <Send size={14} aria-hidden="true" />
                发送
              </Button>
            </div>
            <div className="portal-chat__composer-meta">
              <span className="portal-chat__privacy-hint">
                此聊天室与跑摊现场联通，发言将显示为「{trimmedCustomerName} [客户]」
              </span>
              <span className="portal-chat__char-count ui-num">
                {draftLength} / {MAX_CHAT_BODY}
              </span>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
