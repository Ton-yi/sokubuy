import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AtSign, ImagePlus, Link2, Send, TriangleAlert, X } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import { loadEventMembers, type EventMember } from '../lib/member-operations.ts';
import {
  checkFieldChatImage, downloadFieldChatImage, FieldChatError, fieldChatImageTypes,
  loadFieldChat, sendFieldChatMessage, type FieldChatMessage, type FieldChatScope, type FieldChatSend,
} from '../lib/field-chat.ts';
import './field-chat.css';

type SharedTask = { id: string; label: string };
type Venue = { id: string; name: string };
type Mention = { kind: 'user' | 'venue' | 'all'; id: string; label: string };
type SharedDraft = { body: string; kind?: FieldChatMessage['kind'] };
export type FieldChatProps = FieldChatScope & {
  client: SupabaseClient;
  venues?: readonly Venue[];
  sharedTask?: SharedTask | null;
  onSharedTaskConsumed?: () => void;
  sharedDraft?: SharedDraft | null;
  onSharedDraftConsumed?: () => void;
  onTaskOpen: (taskId: string) => void;
  taskHref?: (taskId: string) => string | undefined;
  active?: boolean;
  onMention?: (message: FieldChatMessage) => void;
};

const clock = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' });

function bySequence(a: FieldChatMessage, b: FieldChatMessage) {
  const x = BigInt(a.sequence), y = BigInt(b.sequence);
  return x < y ? -1 : x > y ? 1 : 0;
}

function ChatImage({ client, scope, path, number }: {
  client: SupabaseClient; scope: FieldChatScope; path: string; number: number;
}) {
  const target = useRef<HTMLButtonElement>(null);
  const [load, setLoad] = useState(false);
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [enlarged, setEnlarged] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (load || !target.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setLoad(true); observer.disconnect(); }
    }, { rootMargin: '80px' });
    observer.observe(target.current);
    return () => observer.disconnect();
  }, [load]);
  useEffect(() => {
    if (!load) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setFailed(false);
    void downloadFieldChatImage(client, scope, path, controller.signal).then(image => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(image);
      setUrl(objectUrl);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [client, scope, path, load, retry]);
  useLayoutEffect(() => {
    if (enlarged && !dialog.current?.open) dialog.current?.showModal();
  }, [enlarged]);
  return <>
    <button ref={target} className="field-chat-image" type="button" data-no-swipe aria-label={url ? `查看聊天图片 ${number}` : undefined} onClick={() => {
      if (url) setEnlarged(true);
      else if (failed) setRetry(value => value + 1);
      else setLoad(true);
    }}>
      {url ? <img src={url} alt={`聊天图片 ${number}`} /> : failed ? '重试图片' : load ? '正在读取图片…' : '查看图片'}
    </button>
    {enlarged && url && <dialog className="field-chat-lightbox" ref={dialog} onClose={() => { setEnlarged(false); target.current?.focus(); }} aria-label="聊天图片">
      <button type="button" className="field-icon-button" aria-label="关闭图片" onClick={() => dialog.current?.close()}><X size={20} /></button>
      <img src={url} alt={`聊天图片 ${number}`} />
    </dialog>}
  </>;
}

export default function FieldChat(props: FieldChatProps) {
  return <ChatRoom key={`${props.teamId}:${props.eventId}:${props.userId}`} {...props} />;
}

function ChatRoom({
  client, teamId, eventId, userId, venues = [], sharedTask, onSharedTaskConsumed,
  sharedDraft, onSharedDraftConsumed, onTaskOpen, taskHref, active = true, onMention,
}: FieldChatProps) {
  const scope = useMemo(() => ({ teamId, eventId, userId }), [teamId, eventId, userId]);
  const [messages, setMessages] = useState<FieldChatMessage[]>([]);
  const [status, setStatus] = useState<'loading' | 'connected' | 'refreshing' | 'offline' | 'denied'>('loading');
  const [error, setError] = useState('');
  const [older, setOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [body, setBody] = useState('');
  const [task, setTask] = useState<SharedTask | null>(null);
  const [kind, setKind] = useState<FieldChatMessage['kind']>('message');
  const [files, setFiles] = useState<File[]>([]);
  const [selected, setSelected] = useState<Mention[]>([]);
  const [mentions, setMentions] = useState<EventMember[]>([]);
  const [memberError, setMemberError] = useState('');
  const [query, setQuery] = useState<{ start: number; end: number; text: string }>();
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<FieldChatSend>();
  const [sending, setSending] = useState(false);
  const refresh = useRef<(venueCheck?: boolean) => void>(() => {});
  const session = useRef<AbortController>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const restoreScroll = useRef<number | null>(null);
  const followEnd = useRef(true);
  const notification = useRef(onMention);
  notification.current = onMention;
  const requestSending = useRef(false);
  const consumedTask = useRef<SharedTask | null>(null);
  const consumedDraft = useRef<SharedDraft | null>(null);
  const rosterCheckedAt = useRef(0);
  const rosterLoading = useRef(false);
  const editorDisabled = pending !== undefined || status === 'denied';

  function merge(next: readonly FieldChatMessage[]) {
    if (!next.length) return;
    setMessages(current => {
      const rows = new Map(current.map(item => [item.id, item]));
      for (const message of next) rows.set(message.id, message);
      return [...rows.values()].sort(bySequence);
    });
  }

  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    let cursor: string | undefined;
    let initial = true;
    let denied = false;
    let receiving = false;
    let queued = false;
    let venueQueued = false;
    let realtimeReady = false;
    const notified = new Set<string>();

    function receive(next: readonly FieldChatMessage[]) {
      merge(next);
      for (const message of next) {
        if (!message.mentioned || notified.has(message.id)) continue;
        notified.add(message.id);
        if (initial) continue;
        setNotice(message.kind === 'rescue' ? `${message.authorName} 发出救援请求` : `${message.authorName} 提及了你`);
        notification.current?.(message);
      }
    }
    async function sync(venueCheck = false) {
      if (controller.signal.aborted || denied) return;
      if (receiving) { queued = true; venueQueued ||= venueCheck; return; }
      receiving = true;
      try {
        let page = await loadFieldChat(client, scope, { after: cursor }, controller.signal);
        if (controller.signal.aborted) return;
        receive(page);
        const first = initial;
        if (first) { setOlder(page.length === 50); initial = false; cursor = '0'; }
        if (page.length) cursor = page.at(-1)?.sequence;
        while (!first && page.length === 50 && cursor) {
          page = await loadFieldChat(client, scope, { after: cursor }, controller.signal);
          if (controller.signal.aborted) return;
          receive(page);
          if (page.length) cursor = page.at(-1)?.sequence;
        }
        // A venue mention may become relevant when a member checks in later.
        // Read the recent window again on the periodic or reconnect sync.
        if (venueCheck && !first) {
          const recent = await loadFieldChat(client, scope, {}, controller.signal);
          if (controller.signal.aborted) return;
          receive(recent);
          // Leave the cursor alone. A newer recent page can arrive after the
          // forward read, and advancing would skip rows in between.
        }
        setStatus(realtimeReady ? 'connected' : 'refreshing');
      } catch (cause) {
        if (controller.signal.aborted) return;
        denied = cause instanceof FieldChatError && cause.denied;
        if (denied) { setMessages([]); setOlder(false); setNotice(''); }
        setStatus(denied ? 'denied' : 'offline');
      } finally {
        receiving = false;
        if (queued && !controller.signal.aborted && !denied) {
          const withVenue = venueQueued;
          queued = false;
          venueQueued = false;
          void sync(withVenue);
        }
      }
    }
    refresh.current = venueCheck => { void sync(venueCheck); };
    const channel = client.channel(`field-chat:${teamId}:${eventId}:${operationId()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'field_chat_messages', filter: `event_id=eq.${eventId}` }, () => { void sync(); })
      .subscribe(state => {
        if (controller.signal.aborted) return;
        realtimeReady = state === 'SUBSCRIBED';
        if (realtimeReady) void sync(true);
      });
    const visible = () => { if (document.visibilityState === 'visible') void sync(true); };
    const reconnect = () => { void sync(true); };
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void sync(true); }, 8_000);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', reconnect);
    void sync();
    return () => {
      controller.abort();
      refresh.current = () => {};
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', reconnect);
      void client.removeChannel(channel);
    };
  }, [client, scope, teamId, eventId]);

  useEffect(() => {
    if (pending || !sharedTask || consumedTask.current === sharedTask) return;
    consumedTask.current = sharedTask;
    setTask(sharedTask);
    onSharedTaskConsumed?.();
  }, [sharedTask, pending, onSharedTaskConsumed]);

  useEffect(() => {
    if (pending || !sharedDraft || consumedDraft.current === sharedDraft) return;
    consumedDraft.current = sharedDraft;
    setBody(value => value.trim() ? `${value.trimEnd()}\n${sharedDraft.body}` : sharedDraft.body);
    setKind(sharedDraft.kind ?? 'message');
    onSharedDraftConsumed?.();
  }, [sharedDraft, pending, onSharedDraftConsumed]);

  useLayoutEffect(() => {
    const log = transcript.current;
    if (!active || !log) return;
    if (restoreScroll.current !== null) {
      log.scrollTop = log.scrollHeight - restoreScroll.current;
      restoreScroll.current = null;
    } else if (followEnd.current) {
      log.scrollTop = log.scrollHeight;
    }
  }, [messages, active]);

  useEffect(() => {
    if (sending || !pending || !messages.some(message => message.id === pending.operationId && message.authorId === userId)) return;
    // The stream can confirm a message whose original HTTP response was lost.
    setBody('');
    setTask(null);
    setKind('message');
    setFiles([]);
    setSelected([]);
    setPending(undefined);
    setError('');
  }, [messages, pending, sending, userId]);

  function refreshRoster() {
    if (rosterLoading.current || Date.now() - rosterCheckedAt.current < 30_000) return;
    rosterLoading.current = true;
    setMemberError('');
    const current = session.current;
    void loadEventMembers(client, teamId, eventId, userId).then(roster => {
      if (current?.signal.aborted) return;
      rosterCheckedAt.current = Date.now();
      setMentions(roster.members.filter(member => member.status === 'active' && member.userId !== userId));
    }).catch(() => {
      if (!current?.signal.aborted) setMemberError('成员名单暂时无法读取。');
    }).finally(() => { rosterLoading.current = false; });
  }
  function findMention(text: string, cursor: number) {
    const token = /(?:^|\s)[@＠]([^\s@＠]*)$/u.exec(text.slice(0, cursor));
    if (!token) { setQuery(undefined); return; }
    setQuery({ start: cursor - token[1].length - 1, end: cursor, text: token[1] });
    refreshRoster();
  }
  function editBody(event: ChangeEvent<HTMLTextAreaElement>) {
    setBody(event.target.value);
    findMention(event.target.value, event.target.selectionStart);
  }
  function addAt() {
    const position = input.current?.selectionStart ?? body.length;
    const prefix = body.slice(0, position);
    const addition = prefix && !/\s$/.test(prefix) ? ' @' : '@';
    const next = prefix + addition + body.slice(input.current?.selectionEnd ?? position);
    setBody(next);
    const cursor = position + addition.length;
    findMention(next, cursor);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(cursor, cursor); });
  }
  function insertMention(value: Mention) {
    if (!query) return;
    const inserted = `@${value.label} `;
    setBody(body.slice(0, query.start) + inserted + body.slice(query.end));
    setSelected(current => [
      ...current.filter(item => item.kind === 'venue' && value.kind === 'venue' ? false : item.id !== value.id || item.kind !== value.kind),
      value,
    ]);
    const cursor = query.start + inserted.length;
    setQuery(undefined);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(cursor, cursor); });
  }
  function chooseFiles(event: ChangeEvent<HTMLInputElement>) {
    const next = [...files, ...Array.from(event.target.files ?? [])];
    event.target.value = '';
    if (next.length > 3) { setError('每条消息最多发送 3 张图片。'); return; }
    try { next.forEach(checkFieldChatImage); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '无法读取所选图片。'); return; }
    setError('');
    setFiles(next);
  }

  async function loadOlder() {
    if (loadingOlder || !messages[0]) return;
    setLoadingOlder(true);
    const current = session.current;
    try {
      const rows = await loadFieldChat(client, scope, { before: messages[0].sequence }, current?.signal);
      if (current?.signal.aborted) return;
      const log = transcript.current;
      if (log && rows.length) restoreScroll.current = log.scrollHeight - log.scrollTop;
      setOlder(rows.length === 50);
      merge(rows);
    } catch (cause) {
      if (!current?.signal.aborted) setError(cause instanceof Error ? cause.message : '较早的消息无法读取。');
    } finally {
      if (!current?.signal.aborted) setLoadingOlder(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (requestSending.current || status === 'denied') return;
    const targets = selected.filter(item => body.includes(`@${item.label} `) || body.trimEnd().endsWith(`@${item.label}`));
    const attempt = pending ?? {
      ...scope, operationId: operationId(), body, kind, files, taskId: task?.id,
      mentionUsers: targets.filter(item => item.kind === 'user').map(item => item.id),
      mentionAll: targets.some(item => item.kind === 'all'),
      mentionVenueId: targets.find(item => item.kind === 'venue')?.id,
    };
    if (!attempt.body.trim() && !attempt.taskId && !attempt.files?.length) return;
    requestSending.current = true;
    setSending(true);
    setPending(attempt);
    setQuery(undefined);
    setError('');
    const current = session.current;
    try {
      const message = await sendFieldChatMessage(client, attempt, current?.signal);
      if (current?.signal.aborted) return;
      followEnd.current = true;
      merge([message]);
      setBody('');
      setTask(null);
      setKind('message');
      setFiles([]);
      setSelected([]);
      setPending(undefined);
      refresh.current();
    } catch (cause) {
      if (current?.signal.aborted) return;
      if (cause instanceof FieldChatError && cause.rejected) {
        setPending(undefined);
        rosterCheckedAt.current = 0;
      }
      setError(cause instanceof Error ? cause.message : '发送结果未确认，请重试同一条消息。');
      refresh.current();
    } finally {
      requestSending.current = false;
      if (!current?.signal.aborted) setSending(false);
    }
  }

  const options: Mention[] = [
    { kind: 'all', id: 'all', label: '全体成员' },
    ...venues.map(venue => ({ kind: 'venue' as const, id: venue.id, label: venue.name })),
    ...mentions.map(member => ({ kind: 'user' as const, id: member.userId, label: member.displayName })),
  ];
  const matching = query ? options.filter(item => item.label.toLowerCase().includes(query.text.toLowerCase()) ||
    (item.kind === 'all' && 'all'.startsWith(query.text.toLowerCase()))).slice(0, 12) : [];
  const canSend = Boolean(pending || body.trim() || task || files.length) && status !== 'denied';

  return <section className="field-chat" hidden={!active} aria-label="活动聊天" data-no-swipe>
    <header className="field-chat-heading">
      <h2>活动聊天</h2>
      <span role="status">{status === 'loading' ? '正在读取…' : status === 'connected' ? '已连接' :
        status === 'refreshing' ? '定时同步' : status === 'denied' ? '无法访问' : '等待重新连接'}</span>
      {(status === 'offline' || status === 'refreshing') && <button type="button" className="text-button" onClick={() => refresh.current(true)}>刷新</button>}
    </header>
    {notice && <div className="field-chat-notice" role="status"><span>{notice}</span><button type="button" className="field-icon-button" aria-label="关闭提及提醒" onClick={() => setNotice('')}><X size={18} /></button></div>}
    <div className="field-chat-transcript" ref={transcript} role="log" aria-live="off" onScroll={event => {
      const log = event.currentTarget;
      followEnd.current = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    }}>
      {older && <button type="button" className="field-chat-older text-button" disabled={loadingOlder} onClick={() => void loadOlder()}>{loadingOlder ? '正在读取…' : '读取较早消息'}</button>}
      {!messages.length && <p className="field-chat-empty">{status === 'loading' ? '正在读取活动消息…' :
        status === 'denied' ? '当前账号无法查看这场活动的聊天。' : status === 'offline' ? '暂时无法读取消息。' : '还没有消息。'}</p>}
      {messages.map(message => <article key={message.id} className={`field-chat-message${message.authorId === userId ? ' own' : ''}${message.kind === 'rescue' ? ' rescue' : ''}`}>
        <div className="field-chat-message-meta"><strong>{message.authorName}</strong><time dateTime={message.createdAt}>{clock.format(new Date(message.createdAt))}</time></div>
        <div className="field-chat-bubble">
          {message.kind === 'rescue' && <strong className="field-chat-rescue"><TriangleAlert size={17} />救援请求</strong>}
          {message.mentionLabels.length > 0 && <div className="field-chat-tags">{message.mentionLabels.map((label, index) => <span key={`${index}:${label}`}>@{label}</span>)}</div>}
          {message.body && <p>{message.body}</p>}
          {message.taskId && <a href={taskHref?.(message.taskId)} className="field-chat-task" onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onTaskOpen(message.taskId!);
          }}><Link2 size={16} />{message.taskLabel ?? '打开任务'}</a>}
          {message.images.length > 0 && <div className="field-chat-images">{message.images.map((path, index) =>
            <ChatImage key={path} client={client} scope={scope} path={path} number={index + 1} />)}</div>}
        </div>
      </article>)}
    </div>
    {status !== 'denied' && <form className="field-chat-compose" onSubmit={submit}>
      {kind === 'rescue' && <div className="field-chat-compose-chip"><TriangleAlert size={16} />救援请求 · @全体成员
        <button type="button" className="field-icon-button" aria-label="切换为普通消息" disabled={editorDisabled} onClick={() => setKind('message')}><X size={16} /></button>
      </div>}
      {task && <div className="field-chat-compose-chip"><Link2 size={16} /><span>{task.label}</span><button type="button" className="field-icon-button" aria-label="移除任务链接" disabled={editorDisabled} onClick={() => setTask(null)}><X size={16} /></button></div>}
      {files.map((file, index) => <div className="field-chat-compose-chip" key={`${file.name}:${index}`}><ImagePlus size={16} /><span>{file.name}</span>
        <button type="button" className="field-icon-button" aria-label={`移除图片 ${index + 1}`} disabled={editorDisabled} onClick={() => setFiles(current => current.filter((_, i) => i !== index))}><X size={16} /></button>
      </div>)}
      {query && !editorDisabled && <div className="field-chat-mentions" aria-label="选择提及对象">
        {matching.map(item => <button key={`${item.kind}:${item.id}`} type="button" onMouseDown={event => event.preventDefault()} onClick={() => insertMention(item)}>
          <span>@{item.label}</span>{item.kind === 'venue' && <small>场馆</small>}
        </button>)}
        {!matching.length && <p>没有匹配的成员或场馆。</p>}
        {memberError && <button type="button" onClick={refreshRoster}>{memberError} 重试</button>}
      </div>}
      <textarea ref={input} value={body} onChange={editBody} rows={2} maxLength={3000} aria-label="消息内容" placeholder="输入消息"
        disabled={editorDisabled} onKeyDown={event => { if (event.key === 'Escape') setQuery(undefined); }} />
      <div className="field-chat-compose-actions">
        <button type="button" className="field-icon-button" disabled={editorDisabled} aria-label="提及成员或场馆" onClick={addAt}><AtSign size={19} /></button>
        <input hidden ref={fileInput} type="file" accept={fieldChatImageTypes} multiple onChange={chooseFiles} />
        <button type="button" className="field-icon-button" disabled={editorDisabled || files.length >= 3} aria-label="添加图片" onClick={() => fileInput.current?.click()}><ImagePlus size={20} /></button>
        <button type="submit" className="field-chat-send" disabled={!canSend || sending}><Send size={17} />{sending ? '发送中…' : pending ? '重试发送' : '发送'}</button>
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
    </form>}
  </section>;
}
