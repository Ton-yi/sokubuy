import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AtSign, ImagePlus, MessageCircle, Pencil, Send, X } from 'lucide-react';
import { checkFieldChatImage, fieldChatImageTypes } from '../lib/field-chat.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import {
  downloadFieldTaskCommentImage, FIELD_TASK_COMMENT_MAX_IMAGES, FIELD_TASK_COMMENT_MAX_LENGTH, FIELD_TASK_COMMENT_PAGE_SIZE,
  FieldTaskCommentError, loadFieldTaskComment, loadFieldTaskComments, loadFieldTaskCommentTargets, writeFieldTaskComment,
  type FieldTaskComment, type FieldTaskCommentScope, type FieldTaskCommentTargets, type FieldTaskCommentWrite,
} from '../lib/field-task-comments.ts';
import { operationId } from '../lib/id.ts';
import './field-chat.css';
import './field-task-comments.css';

type Props = FieldTaskCommentScope & {
  client: SupabaseClient;
  canWrite?: boolean;
  focusCommentId?: string;
  autoFocusComposer?: boolean;
  onChanged?: () => void;
};

type Mention = { kind: 'member' | 'hall' | 'all'; id: string; label: string; hint?: string };
type MentionQuery = { start: number; end: number; text: string };
const allMembers: Mention = { kind: 'all', id: 'all', label: '全体成员' };
const clock = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

function byTime(a: FieldTaskComment, b: FieldTaskComment) {
  return Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
    (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id.localeCompare(b.id));
}

function errorText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function mentionOptions(targets: FieldTaskCommentTargets | undefined, userId: string): Mention[] {
  const members = targets?.members.filter(member => member.userId !== userId) ?? [];
  const halls = targets?.halls ?? [];
  const counts = new Map<string, number>([[allMembers.label, 1]]);
  for (const label of [...members.map(member => member.displayName), ...halls.map(hall => hall.name)]) {
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [allMembers,
    ...members.map(({ userId, displayName }) => ({
      kind: 'member' as const, id: userId,
      label: counts.get(displayName) === 1 ? displayName : `${displayName}（${userId.slice(-4)}）`,
    })),
    ...halls.map(({ id, name, venueName }) => ({
      kind: 'hall' as const, id, label: counts.get(name) === 1 ? name : `${name}（${venueName}）`, hint: venueName,
    })),
  ];
}

function hasMention(body: string, label: string) {
  return body.includes(`@${label} `) || body.includes(`@${label}\n`) || body.trimEnd().endsWith(`@${label}`);
}

function isExistingMention(mention: Mention, comment: FieldTaskComment) {
  if (mention.kind === 'all') return comment.mentionAll;
  return (mention.kind === 'member' ? comment.mentionUserIds : comment.mentionHallIds).includes(mention.id);
}

function CommentAttachment({ client, scope, path, index }: {
  client: SupabaseClient; scope: FieldTaskCommentScope; path: string; index: number;
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [requested, setRequested] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (requested || !opener.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setRequested(true);
    }, { rootMargin: '60px' });
    observer.observe(opener.current);
    return () => observer.disconnect();
  }, [requested]);
  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setUrl('');
    setFailed(false);
    void withFieldRequestDeadline(controller.signal, signal => downloadFieldTaskCommentImage(client, scope, path, signal)).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [requested, attempt, client, scope, path]);
  const label = `评论图 ${index + 1}`;
  return <>
    <button ref={opener} className="field-chat-image" type="button" aria-label={url ? `查看${label}` : undefined} onClick={() => {
      if (url) dialog.current?.showModal();
      else if (failed) setAttempt(value => value + 1);
      else setRequested(true);
    }}>{url ? <img src={url} alt={label} /> : failed ? '重试图片' : requested ? '读取图片中…' : '查看图片'}</button>
    {url && <dialog ref={dialog} className="field-chat-lightbox" aria-label={label}
      onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
      onClose={() => opener.current?.focus({ preventScroll: true })}>
      <button className="field-icon-button" type="button" aria-label="关闭图片" onClick={() => dialog.current?.close()}><X size={20} /></button>
      <img src={url} alt={label} />
    </dialog>}
  </>;
}

function CommentComposer({ client, scope, editing, lifetime, autoFocus, onCancel, onSaved, onDenied }: {
  client: SupabaseClient;
  scope: FieldTaskCommentScope;
  editing?: FieldTaskComment;
  lifetime: AbortSignal | undefined;
  autoFocus?: boolean;
  onCancel: () => void;
  onSaved: (comment: FieldTaskComment) => void;
  onDenied: () => void;
}) {
  const [body, setBody] = useState(editing?.body ?? '');
  const [keptImages, setKeptImages] = useState<readonly string[]>(editing?.images ?? []);
  const [files, setFiles] = useState<readonly File[]>([]);
  const [targets, setTargets] = useState<FieldTaskCommentTargets>();
  const [selected, setSelected] = useState<Mention[]>([]);
  const [query, setQuery] = useState<MentionQuery>();
  const [pending, setPending] = useState<FieldTaskCommentWrite>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [targetError, setTargetError] = useState('');
  const [targetsLoading, setTargetsLoading] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const sendLock = useRef(false);
  const targetsLock = useRef(false);
  const targetsCheckedAt = useRef(0);
  const composing = useRef(false);
  const suppressImeEnter = useRef(0);
  const allowNewline = useRef(false);
  const options = useMemo(() => mentionOptions(targets, scope.userId), [targets, scope.userId]);
  const imageCount = keptImages.length + files.length;

  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  useEffect(() => {
    const composer = input.current;
    if (!composer) return;
    function onLineBreak(event: InputEvent) {
      if (!event.cancelable || event.isComposing || composing.current ||
        (event.inputType !== 'insertLineBreak' && event.inputType !== 'insertParagraph')) return;
      if (allowNewline.current) { allowNewline.current = false; return; }
      event.preventDefault();
      if (performance.now() >= suppressImeEnter.current) composer?.form?.requestSubmit();
    }
    composer.addEventListener('beforeinput', onLineBreak);
    return () => composer.removeEventListener('beforeinput', onLineBreak);
  }, []);

  const refreshTargets = useCallback(() => {
    if (!lifetime || lifetime.aborted || targetsLock.current || Date.now() - targetsCheckedAt.current < 30_000) return;
    targetsLock.current = true;
    setTargetsLoading(true);
    setTargetError('');
    void withFieldRequestDeadline(lifetime, signal => loadFieldTaskCommentTargets(client, scope, signal)).then(data => {
      if (lifetime.aborted) return;
      targetsCheckedAt.current = Date.now();
      setTargets(data);
    }).catch(cause => {
      if (lifetime.aborted) return;
      if (cause instanceof FieldTaskCommentError && cause.denied) onDenied();
      else setTargetError('提及选项暂时无法读取。');
    }).finally(() => {
      targetsLock.current = false;
      if (!lifetime.aborted) setTargetsLoading(false);
    });
  }, [client, scope, lifetime, onDenied]);
  useEffect(() => {
    if (editing && (editing.mentionUserIds.length || editing.mentionHallIds.length)) refreshTargets();
  }, [editing, refreshTargets]);

  function trackMention(text: string, cursor: number) {
    const match = /(?:^|\s)[@＠]([^\s@＠]*)$/u.exec(text.slice(0, cursor));
    if (!match) { setQuery(undefined); return; }
    setQuery({ start: cursor - match[1].length - 1, end: cursor, text: match[1] });
    refreshTargets();
  }

  function setTextAt(text: string, cursor: number) {
    setBody(text);
    requestAnimationFrame(() => {
      input.current?.focus({ preventScroll: true });
      input.current?.setSelectionRange(cursor, cursor);
    });
  }

  function addAt() {
    const cursor = input.current?.selectionStart ?? body.length;
    const prefix = body.slice(0, cursor);
    const addition = prefix && !/\s$/u.test(prefix) ? ' @' : '@';
    const next = prefix + addition + body.slice(input.current?.selectionEnd ?? cursor);
    setTextAt(next, cursor + addition.length);
    trackMention(next, cursor + addition.length);
  }

  function insertMention(mention: Mention) {
    if (!query) return;
    const text = `@${mention.label} `;
    setTextAt(body.slice(0, query.start) + text + body.slice(query.end), query.start + text.length);
    setSelected(current => [...current.filter(item => item.id !== mention.id || item.kind !== mention.kind), mention]);
    setQuery(undefined);
  }

  function chooseFiles(chosen: readonly File[]) {
    if (pending || !chosen.length) return;
    try {
      chosen.forEach(checkFieldChatImage);
      if (chosen.length + imageCount > FIELD_TASK_COMMENT_MAX_IMAGES) {
        setError(`每条评论最多添加 ${FIELD_TASK_COMMENT_MAX_IMAGES} 张图片。`);
        return;
      }
      setFiles(current => [...current, ...chosen]);
      setError('');
    } catch (cause) { setError(errorText(cause, '请选择有效的评论图片。')); }
  }

  function composeKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Escape' && query) {
      event.stopPropagation();
      setQuery(undefined);
    }
    if (event.key !== 'Enter') return;
    allowNewline.current = false;
    if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229) {
      suppressImeEnter.current = performance.now() + 50;
      return;
    }
    if (event.shiftKey) {
      allowNewline.current = true;
      window.setTimeout(() => { allowNewline.current = false; });
      return;
    }
    event.preventDefault();
    if (performance.now() >= suppressImeEnter.current) event.currentTarget.form?.requestSubmit();
  }

  function buildAttempt(): FieldTaskCommentWrite {
    const keepOriginalTargets = editing && (editing.body === body || (editing.mentionLabels.length > 0 &&
      editing.mentionLabels.every(label => hasMention(body, label))));
    const active = [...selected, ...options.filter(item => editing && isExistingMention(item, editing))]
      .filter(item => hasMention(body, item.label));
    return {
      operationId: operationId(), comment: editing, body, keptImages, files,
      mentionUsers: [...(keepOriginalTargets ? editing.mentionUserIds : []),
        ...active.filter(item => item.kind === 'member').map(item => item.id)],
      mentionAll: active.some(item => item.kind === 'all') || Boolean(keepOriginalTargets && editing.mentionAll),
      mentionHallIds: [...(keepOriginalTargets ? editing.mentionHallIds : []),
        ...active.filter(item => item.kind === 'hall').map(item => item.id)],
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lifetime || lifetime.aborted || sendLock.current || (!pending && !body.trim() && !imageCount)) return;
    const draft = pending ?? buildAttempt();
    sendLock.current = true;
    setPending(draft);
    setSending(true);
    setError('');
    setQuery(undefined);
    try {
      const saved = await withFieldRequestDeadline(lifetime, signal => writeFieldTaskComment(client, scope, draft, signal), 45_000);
      if (lifetime.aborted) return;
      setBody('');
      setKeptImages([]);
      setFiles([]);
      setSelected([]);
      setPending(undefined);
      onSaved(saved);
    } catch (cause) {
      if (lifetime.aborted) return;
      if (cause instanceof FieldTaskCommentError) {
        if (cause.denied) onDenied();
        if (cause.rejected) setPending(undefined);
      }
      setError(errorText(cause, '保存结果尚未确认，可重试同一条评论。'));
    } finally {
      sendLock.current = false;
      if (!lifetime.aborted) setSending(false);
    }
  }

  const search = query?.text.normalize('NFKC').toLowerCase();
  const matching = search === undefined ? [] : options.filter(item => item.label.normalize('NFKC').toLowerCase().includes(search) ||
    item.hint?.normalize('NFKC').toLowerCase().includes(search) || (item.kind === 'all' && 'all'.startsWith(search)));
  const disabled = Boolean(pending);
  return <form className="field-chat-compose field-task-comment-compose" onSubmit={submit}>
    {keptImages.map((path, index) => <div className="field-chat-compose-chip" key={path}><ImagePlus size={16} /><span>评论图 {index + 1}</span>
      <button type="button" className="field-icon-button" aria-label={`移除评论图 ${index + 1}`} disabled={disabled}
        onClick={() => setKeptImages(current => current.filter(item => item !== path))}><X size={16} /></button>
    </div>)}
    {files.map((file, index) => <div className="field-chat-compose-chip" key={`${file.name}:${index}`}><ImagePlus size={16} /><span>{file.name}</span>
      <button type="button" className="field-icon-button" aria-label={`移除待上传图片 ${index + 1}`} disabled={disabled}
        onClick={() => setFiles(current => current.filter((_, position) => position !== index))}><X size={16} /></button>
    </div>)}
    {query && !disabled && <div className="field-chat-mentions" aria-label="选择提及对象" data-no-swipe>
      {matching.map(item => <button key={`${item.kind}:${item.id}`} type="button" onMouseDown={event => event.preventDefault()}
        onClick={() => insertMention(item)}><span>@{item.label}</span>{item.hint && <small>展厅 · {item.hint}</small>}</button>)}
      {targetsLoading && <p role="status">读取成员与展厅…</p>}
      {!matching.length && !targetsLoading && !targetError && <p>没有匹配的成员或展厅。</p>}
      {targetError && <button type="button" onClick={refreshTargets}>{targetError} 重试</button>}
    </div>}
    <textarea ref={input} value={body} rows={2} maxLength={FIELD_TASK_COMMENT_MAX_LENGTH} disabled={disabled}
      data-field-comment aria-label={editing ? '编辑评论' : '评论内容'} placeholder="添加评论，可粘贴图片" enterKeyHint="send"
      onChange={event => { setBody(event.currentTarget.value); trackMention(event.currentTarget.value, event.currentTarget.selectionStart); }}
      onPaste={event => {
        const images = [...event.clipboardData.files].filter(file => file.type.startsWith('image/'));
        if (images.length) { event.preventDefault(); chooseFiles(images); }
      }}
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={event => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        chooseFiles([...event.dataTransfer.files]);
      }}
      onKeyDown={composeKey} onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; suppressImeEnter.current = performance.now() + 50; }} />
    <div className="field-chat-compose-actions">
      <button type="button" className="field-icon-button" aria-label="提及成员或展厅" disabled={disabled} onClick={addAt}><AtSign size={19} /></button>
      <input hidden ref={fileInput} type="file" accept={fieldChatImageTypes} multiple onChange={event => {
        chooseFiles([...(event.currentTarget.files ?? [])]);
        event.currentTarget.value = '';
      }} />
      <button type="button" className="field-icon-button" aria-label="添加评论图" disabled={disabled || imageCount >= FIELD_TASK_COMMENT_MAX_IMAGES}
        onClick={() => fileInput.current?.click()}><ImagePlus size={20} /></button>
      {editing && <button type="button" className="text-button" disabled={disabled} onClick={onCancel}>取消</button>}
      <button type="submit" className="field-chat-send" disabled={sending || (!pending && !body.trim() && !imageCount)}>
        <Send size={16} />{sending ? '保存中…' : pending ? '重试保存' : editing ? '保存修改' : '发表评论'}</button>
    </div>
    {error && <p className="field-error" role="alert">{error}</p>}
  </form>;
}

export default function FieldTaskComments(props: Props) {
  return <CommentThread key={`${props.teamId}:${props.eventId}:${props.taskId}:${props.userId}`} {...props} />;
}

function CommentThread({ client, teamId, eventId, taskId, userId, canWrite = true, focusCommentId, autoFocusComposer, onChanged }: Props) {
  const scope = useMemo(() => ({ teamId, eventId, taskId, userId }), [teamId, eventId, taskId, userId]);
  const headingId = useId();
  const [comments, setComments] = useState<FieldTaskComment[]>([]);
  const [editing, setEditing] = useState<FieldTaskComment>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'offline' | 'denied'>('loading');
  const [error, setError] = useState('');
  const [hasOlder, setHasOlder] = useState(false);
  const [readingOlder, setReadingOlder] = useState(false);
  const [controller, setController] = useState<AbortController>();
  const oldest = useRef<FieldTaskComment | undefined>(undefined);
  const hasLoadedOlder = useRef(false);
  const refresh = useRef<() => void>(() => {});
  const focused = useRef<string | undefined>(undefined);
  const change = useRef(onChanged);
  change.current = onChanged;

  function merge(incoming: readonly FieldTaskComment[]) {
    if (!incoming.length) return;
    setComments(previous => {
      const rows = new Map(previous.map(item => [item.id, item]));
      for (const item of incoming) {
        const former = rows.get(item.id);
        if (!former || BigInt(item.version) >= BigInt(former.version)) rows.set(item.id, item);
      }
      return [...rows.values()].sort(byTime);
    });
  }

  const deny = useCallback(() => {
    setStatus('denied');
    setComments([]);
    setHasOlder(false);
    setEditing(undefined);
    setError('当前账号无法访问这项任务的评论。');
  }, []);

  useEffect(() => {
    const lifetime = new AbortController();
    setController(lifetime);
    let fetching = false;
    let again = false;
    async function read() {
      if (lifetime.signal.aborted) return;
      if (fetching) { again = true; return; }
      fetching = true;
      try {
        const rows = await withFieldRequestDeadline(lifetime.signal, signal => loadFieldTaskComments(client, scope, undefined, signal));
        if (lifetime.signal.aborted) return;
        merge(rows);
        if (!hasLoadedOlder.current) {
          oldest.current = rows.at(-1);
          setHasOlder(rows.length === FIELD_TASK_COMMENT_PAGE_SIZE);
        }
        setStatus('ready');
        setError('');
      } catch (cause) {
        if (lifetime.signal.aborted) return;
        if (cause instanceof FieldTaskCommentError && cause.denied) deny();
        else { setStatus('offline'); setError(errorText(cause, '评论暂时无法读取。')); }
      } finally {
        fetching = false;
        if (again) { again = false; void read(); }
      }
    }
    refresh.current = () => { void read(); };
    const channel = client.channel(`task-comments:${scope.taskId}:${scope.userId}:${operationId()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'field_task_comments', filter: `task_id=eq.${scope.taskId}` }, payload => {
        const id = 'id' in payload.new ? payload.new.id : undefined;
        if (typeof id !== 'string') { void read(); return; }
        void withFieldRequestDeadline(lifetime.signal, signal => loadFieldTaskComment(client, scope, id, signal))
          .then(row => {
            if (lifetime.signal.aborted || !row) return;
            merge([row]);
            change.current?.();
          }).catch(() => { if (!lifetime.signal.aborted) void read(); });
      })
      .subscribe(status => { if (status === 'SUBSCRIBED') void read(); });
    const foreground = () => { if (!document.hidden) void read(); };
    window.addEventListener('online', foreground);
    document.addEventListener('visibilitychange', foreground);
    const interval = window.setInterval(foreground, 25_000);
    void read();
    return () => {
      lifetime.abort();
      window.clearInterval(interval);
      window.removeEventListener('online', foreground);
      document.removeEventListener('visibilitychange', foreground);
      void client.removeChannel(channel);
    };
  }, [client, scope, deny]);

  const hasFocusedComment = comments.some(comment => comment.id === focusCommentId);
  useEffect(() => {
    if (!focusCommentId || !controller || hasFocusedComment || status === 'denied') return;
    const lifetime = new AbortController();
    const cancel = () => lifetime.abort();
    controller.signal.addEventListener('abort', cancel, { once: true });
    void withFieldRequestDeadline(lifetime.signal, signal => loadFieldTaskComment(client, scope, focusCommentId, signal))
      .then(row => { if (row && !lifetime.signal.aborted) merge([row]); })
      .catch(cause => {
        if (cause instanceof FieldTaskCommentError && cause.denied && !lifetime.signal.aborted) deny();
      });
    return () => { controller.signal.removeEventListener('abort', cancel); cancel(); };
  }, [client, scope, controller, focusCommentId, hasFocusedComment, status, deny]);

  useEffect(() => {
    if (!focusCommentId) { focused.current = undefined; return; }
    if (!hasFocusedComment || focused.current === focusCommentId) return;
    const row = document.getElementById(`field-comment-${headingId}-${focusCommentId}`);
    row?.scrollIntoView({ block: 'nearest' });
    row?.focus({ preventScroll: true });
    focused.current = focusCommentId;
  }, [focusCommentId, hasFocusedComment, headingId]);

  async function readOlder() {
    if (!controller || !oldest.current || readingOlder) return;
    setReadingOlder(true);
    const cursor = oldest.current;
    try {
      const rows = await withFieldRequestDeadline(controller.signal, signal => loadFieldTaskComments(client, scope, cursor, signal));
      if (controller.signal.aborted) return;
      hasLoadedOlder.current = true;
      oldest.current = rows.at(-1) ?? oldest.current;
      setHasOlder(rows.length === FIELD_TASK_COMMENT_PAGE_SIZE);
      setError('');
      merge(rows);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof FieldTaskCommentError && cause.denied) deny();
      else setError(errorText(cause, '较早的评论暂时无法读取。'));
    } finally { if (!controller.signal.aborted) setReadingOlder(false); }
  }

  function saved(comment: FieldTaskComment) {
    merge([comment]);
    setEditing(current => current?.id === comment.id ? undefined : current);
    change.current?.();
  }

  return <section className="field-task-comments" aria-labelledby={headingId}>
    <h3 id={headingId}><MessageCircle size={17} />评论</h3>
    {hasOlder && <button className="text-button field-task-comments-older" type="button" disabled={readingOlder}
      onClick={() => void readOlder()}>{readingOlder ? '读取中…' : '读取较早的评论'}</button>}
    {error && <div className="field-task-comments-notice" role="status"><span>{error}</span>
      {status !== 'denied' && <button className="text-button" type="button" onClick={() => refresh.current()}>重试</button>}</div>}
    {status === 'loading' && !comments.length && <p className="field-task-comments-empty" role="status">正在读取评论…</p>}
    {status === 'ready' && !comments.length && <p className="field-task-comments-empty">暂无评论</p>}
    {status !== 'denied' && <div className="field-task-comment-list">
      {comments.map(comment => <article className="field-task-comment" key={comment.id} tabIndex={-1}
        id={`field-comment-${headingId}-${comment.id}`} data-comment-highlight={focusCommentId === comment.id || undefined}>
        <header>
          <div className="field-task-comment-author"><strong>{comment.authorName}</strong>
            <time dateTime={comment.createdAt}>{clock.format(new Date(comment.createdAt))}</time>
            {comment.editedAt && <small title={`编辑于 ${clock.format(new Date(comment.editedAt))}（日本时间）`}>已编辑</small>}
          </div>
          {canWrite && !editing && comment.authorId === userId && <button className="field-icon-button" type="button" aria-label="编辑这条评论"
            onClick={() => setEditing(comment)}><Pencil size={15} /></button>}
        </header>
        {editing?.id === comment.id ? <CommentComposer key={editing.id} client={client} scope={scope} editing={editing}
          lifetime={controller?.signal} autoFocus onCancel={() => setEditing(undefined)} onSaved={saved} onDenied={deny} /> : <>
          {comment.mentionLabels.length > 0 && <div className="field-chat-tags">
            {comment.mentionLabels.map((label, index) => <span key={`${label}:${index}`}>@{label}</span>)}</div>}
          {comment.body && <p>{comment.body}</p>}
          {comment.images.length > 0 && <div className="field-chat-images">{comment.images.map((path, index) =>
            <CommentAttachment key={path} client={client} scope={scope} path={path} index={index} />)}</div>}
        </>}
      </article>)}
    </div>}
    {canWrite && status !== 'denied' && <div hidden={Boolean(editing)}>
      <CommentComposer client={client} scope={scope} lifetime={controller?.signal}
        autoFocus={autoFocusComposer} onCancel={() => {}} onSaved={saved} onDenied={deny} />
    </div>}
  </section>;
}
