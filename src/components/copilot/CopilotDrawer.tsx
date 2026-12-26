import { useEffect, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowUpRight, Layers, X } from 'lucide-react';
import { useFieldDeepMessages } from '../../i18n/field-deep.ts';
import { useLocale } from '../../i18n/index.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import {
  COPILOT_MAX_IMAGES, createCopilotThread, deleteCopilotThread, invokeSokubuyCopilot,
  listCopilotMessages, listCopilotThreads, signCopilotAttachmentUrls,
  uploadCopilotImages, type CopilotDesktopEntryMode, type CopilotExecutedResult, type CopilotMessage,
  type CopilotNavAction, type CopilotThread,
} from '../../lib/ai-copilot.ts';
import { createReplyAttempt, pendingReplyGroup } from '../../lib/copilot-replies.ts';
import { parseImportedChatFile, type ParsedChatImport } from '../../lib/copilot-chat-import.ts';
import { Button } from '../../ui/index.ts';
import { UnifiedChatComposer } from '../chat-composer/UnifiedChatComposer.tsx';
import { useChatComposerViewport } from '../chat-composer/useChatComposerViewport.ts';
import { CopilotChatImportControl } from './CopilotChatImportControl.tsx';
import { CopilotDrawerChrome, CopilotThumbs, type CopilotThumbItem } from './CopilotDrawerChrome.tsx';
import {
  CHAT_EXT_RE, NON_RETRYABLE_SEND_ERRORS, OTHER_OPEN_LAYERS, QUICK_ASKS, SEND_ERRORS,
  appendCopilotReplyCompat, appendCopilotUserMessageCompat, errorCode, hasFinePointer,
  isCompactViewport, resolveAssignedAttachments, resolveProposalSourceContext,
} from './copilot-drawer-helpers.ts';
import type { CopilotJoinEventOutcome, CopilotJoinEventRequest, CopilotPreviewEventInfo } from './CopilotJoinGuidance.tsx';
import { CopilotMultiProposalStack } from './CopilotMultiProposalStack.tsx';
import { COPILOT_PROPOSAL_ERRORS, type CopilotEventOption } from './CopilotProposalCard.tsx';
import { useCopilotDrawerActions } from './useCopilotDrawerActions.ts';
import './copilot-drawer.css';

export type CopilotDrawerProps = {
  open: boolean; onClose: () => void; client: SupabaseClient; userId: string;
  activeTeamId?: string | null; activeEventId?: string | null; previewEventId?: string | null;
  previewEvent?: CopilotPreviewEventInfo | null;
  events: readonly CopilotEventOption[]; desktopEntryMode: CopilotDesktopEntryMode;
  onChangeDesktopEntryMode?: (next: CopilotDesktopEntryMode) => void;
  showDesktopModeToggle?: boolean; onNavigate?: (action: CopilotNavAction) => void;
  onTasksMutated?: (result: CopilotExecutedResult) => void;
  onJoinEvent?: (request: CopilotJoinEventRequest) => Promise<CopilotJoinEventOutcome>;
  onOpenDemandImport?: (teamId: string, eventId: string) => void;
};

type PendingImage = { file: File; url: string };
type InlineImages = NonNullable<Parameters<typeof invokeSokubuyCopilot>[2]['images']>;
type History = Array<Pick<CopilotMessage, 'role' | 'content'>>;

export default function CopilotDrawer(props: CopilotDrawerProps) {
  return <CopilotDrawerBody key={props.userId} {...props} />;
}

function CopilotDrawerBody({
  open, onClose, client, userId, activeTeamId = null, activeEventId = null, previewEventId = null, previewEvent = null,
  events, desktopEntryMode, onChangeDesktopEntryMode, showDesktopModeToggle = false,
  onNavigate, onTasksMutated, onJoinEvent, onOpenDemandImport,
}: CopilotDrawerProps) {
  const { t } = useWorkspaceMessages();
  const { t: tComposer } = useFieldDeepMessages();
  const { locale } = useLocale();
  const [threads, setThreads] = useState<CopilotThread[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<CopilotMessage[]>([]);
  const [text, setText] = useState('');
  const [images, setImages] = useState<PendingImage[]>([]);
  const [importedChat, setImportedChat] = useState<ParsedChatImport | null>(null);
  const [outgoing, setOutgoing] = useState<{ content: string; thumbs: CopilotThumbItem[] } | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [sending, setSending] = useState(false);
  const [banner, setBanner] = useState<{ text: string; retry?: () => void } | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [signedUrls, setSignedUrls] = useState<ReadonlyMap<string, string>>(new Map());
  const [sharedJoinedBySource, setSharedJoinedBySource] = useState<Readonly<Record<string, CopilotEventOption>>>({});
  const panelRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const loadRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  const objectUrlsRef = useRef(new Set<string>());
  const localUrlsRef = useRef(new Map<string, string>());
  const localFilesRef = useRef(new Map<string, File[]>());
  const executedRef = useRef(new Map<string, Partial<CopilotMessage>>());
  const activeThreadIdRef = useRef<string | null>(threadId);
  activeThreadIdRef.current = threadId;
  const effectivePreviewEventId = activeEventId ? null : (previewEventId ?? previewEvent?.eventId ?? null);
  const { keyboardOffset } = useChatComposerViewport({ enabled: open, containerRef: panelRef, targetRef: panelRef });
  const markSending = (next: boolean) => { sendingRef.current = next; setSending(next); };
  const sendErrorText = (cause: unknown) => t(SEND_ERRORS[errorCode(cause)] ?? 'copilotErrGeneric');
  function proposalErrorText(cause: unknown) {
    const message = errorCode(cause);
    if (COPILOT_PROPOSAL_ERRORS[message]) return t(COPILOT_PROPOSAL_ERRORS[message]);
    if (message.startsWith('当前账号无法')) return t('copilotProposalErrNoPermission');
    return locale === 'zh-CN' && /\p{Script=Han}/u.test(message) ? message : t('copilotErrGeneric');
  }

  async function sync(preferred: string | null) {
    loadRef.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    loadRef.current = controller;
    setSyncing(true);
    try {
      const list = await listCopilotThreads(client, userId, 30, signal);
      const next = (list.find(item => item.id === preferred) ?? list[0])?.id ?? null;
      const rows = next ? await listCopilotMessages(client, userId, next, 60, signal) : [];
      if (signal.aborted) return;
      setThreads(list); setThreadId(next);
      setMessages(rows.map(row => ({ ...row, ...executedRef.current.get(row.id) })));
    } catch (cause) {
      if (!signal.aborted) setBanner({ text: sendErrorText(cause), retry: () => void sync(preferred) });
    } finally {
      if (!signal.aborted) setSyncing(false);
    }
  }
  useEffect(() => {
    if (open && !sendingRef.current) void sync(threadId);
    return () => loadRef.current?.abort();
  }, [open, client]);
  useEffect(() => () => objectUrlsRef.current.forEach(url => URL.revokeObjectURL(url)), []);

  useEffect(() => {
    if (!open) return undefined;
    const panel = panelRef.current;
    const opener = document.activeElement;
    (hasFinePointer() ? inputRef.current : panel)?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      if (!panel?.contains(document.activeElement) && document.querySelector(OTHER_OPEN_LAYERS)) return;
      event.preventDefault(); closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const focusLost = document.activeElement === document.body || panel?.contains(document.activeElement);
      if (focusLost && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  const unsignedPaths = [...new Set(messages.flatMap(item =>
    [...item.attachments, ...(item.sourceAttachments ?? [])].map(file => file.path)))]
    .filter(path => !localUrlsRef.current.has(path)).join('\n');
  useEffect(() => {
    if (!open || !unsignedPaths) return undefined;
    const controller = new AbortController();
    signCopilotAttachmentUrls(client, userId, unsignedPaths.split('\n'), controller.signal)
      .then(urls => { if (!controller.signal.aborted) setSignedUrls(urls); })
      .catch(() => { /* Optional thumbnails. */ });
    return () => controller.abort();
  }, [open, client, userId, unsignedPaths]);

  useEffect(() => {
    const list = listRef.current;
    const last = list?.lastElementChild;
    if (list && last instanceof HTMLElement) list.scrollTop = last.offsetTop - 12;
  }, [open, messages.length, outgoing, sending]);

  function showThread(id: string | null) {
    if (sendingRef.current) return;
    loadRef.current?.abort();
    activeThreadIdRef.current = id;
    setBanner(null); setDeleteArmed(false); setThreadId(id); setMessages([]);
    if (id) void sync(id);
    else { setSyncing(false); inputRef.current?.focus({ preventScroll: true }); }
  }
  async function removeThread() {
    if (!threadId) return;
    setDeleteArmed(!deleteArmed);
    if (!deleteArmed) { window.setTimeout(() => setDeleteArmed(false), 4000); return; }
    setSyncing(true);
    try {
      await deleteCopilotThread(client, userId, threadId);
      for (const msg of messages) {
        localFilesRef.current.delete(msg.id);
        for (const att of msg.attachments) {
          const url = localUrlsRef.current.get(att.path);
          if (url) { URL.revokeObjectURL(url); objectUrlsRef.current.delete(url); localUrlsRef.current.delete(att.path); }
        }
      }
      setThreadId(null); setMessages([]); await sync(null);
    } catch (cause) {
      setBanner({ text: sendErrorText(cause) }); setSyncing(false);
    }
  }
  function attachFiles(files: File[]) {
    const room = Math.max(0, COPILOT_MAX_IMAGES - images.length);
    if (files.length > room) setBanner({ text: tComposer('uccMaxImagesTitle', { max: COPILOT_MAX_IMAGES }) });
    const added = files.slice(0, room).map(file => ({ file, url: URL.createObjectURL(file) }));
    added.forEach(({ url }) => objectUrlsRef.current.add(url));
    setImages(prev => [...prev, ...added].slice(0, COPILOT_MAX_IMAGES));
  }
  function removeImage(url: string) {
    URL.revokeObjectURL(url); objectUrlsRef.current.delete(url);
    setImages(prev => prev.filter(item => item.url !== url));
  }
  function handleFootDrop(event: ReactDragEvent<HTMLDivElement>) {
    const chatFile = Array.from(event.dataTransfer?.files ?? []).find(file => CHAT_EXT_RE.test(file.name));
    if (!chatFile) return;
    event.preventDefault(); event.stopPropagation();
    void parseImportedChatFile(chatFile, locale).then(parsed => {
      if (!parsed.cleanedText) { setBanner({ text: t('copilotChatImportErrEmpty') }); return; }
      setImportedChat(parsed); setText(parsed.promptText);
    }).catch(cause => {
      setBanner({ text: t(errorCode(cause) === 'CHAT_FILE_TOO_LARGE' ? 'copilotChatImportErrTooLarge' : 'copilotChatImportErrEmpty') });
    });
  }

  function requestReply(id: string, sourceId: string, message: string, inline: InlineImages, history: History) {
    const submit = createReplyAttempt(
      () => invokeSokubuyCopilot(client, userId, {
        message, images: inline, history, activeTeamId, activeEventId, previewEventId: effectivePreviewEventId, locale,
      }),
      answer => appendCopilotReplyCompat(client, userId, id, sourceId, answer),
    );
    async function attempt() {
      markSending(true); setBanner(null);
      try {
        const rows = await submit();
        if (activeThreadIdRef.current === id) {
          const ids = new Set(rows.map(row => row.id));
          setMessages(prev => [...prev.filter(row => !ids.has(row.id)), ...rows]);
        }
      } catch (cause) {
        const code = errorCode(cause);
        setBanner({ text: sendErrorText(cause), retry: NON_RETRYABLE_SEND_ERRORS.has(code) ? undefined : () => void attempt() });
      } finally {
        markSending(false);
      }
    }
    return attempt();
  }
  async function send(raw: string, picked: PendingImage[]) {
    const content = raw.trim();
    const history = messages.filter(item => item.content.trim()).slice(-10).map(item => ({ role: item.role, content: item.content }));
    markSending(true); setBanner(null);
    setOutgoing({ content, thumbs: picked.map(({ url, file }) => ({ url, name: file.name })) });
    try {
      const thread = threads.find(item => item.id === threadId)
        ?? await createCopilotThread(client, userId, { activeTeamId, activeEventId });
      activeThreadIdRef.current = thread.id;
      setThreadId(thread.id);
      setThreads(prev => [thread, ...prev.filter(item => item.id !== thread.id)]);
      const uploads = await uploadCopilotImages(client, userId, thread.id, picked.map(({ file }) => file));
      const attachments = uploads.map(({ attachment }) => attachment);
      const saved = await appendCopilotUserMessageCompat(client, userId, { threadId: thread.id, content, attachments });
      localFilesRef.current.set(saved.id, picked.map(({ file }) => file));
      picked.forEach(({ url }, index) => localUrlsRef.current.set(attachments[index]!.path, url));
      if (activeThreadIdRef.current === thread.id) setMessages(prev => [...prev, saved]);
      setThreads(prev => prev.map(item => (item.id === thread.id ? { ...item, title: saved.threadTitle ?? item.title } : item)));
      setOutgoing(null);
      await requestReply(thread.id, saved.id, content, uploads.map(({ inlineImage }) => inlineImage), history);
    } catch (cause) {
      setText(prev => prev || raw); setImages(prev => (prev.length > 0 ? prev : picked));
      setBanner({ text: sendErrorText(cause) }); setOutgoing(null); markSending(false);
    }
  }
  function submitComposer() {
    if (sendingRef.current || locked || (!text.trim() && images.length === 0)) return;
    const outgoingText = text; const outgoingImages = images;
    setText(''); setImages([]); setImportedChat(null);
    void send(outgoingText, outgoingImages);
  }
  function composeKey(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!hasFinePointer()) return;
    event.preventDefault();
    if (!event.repeat) submitComposer();
  }

  const {
    busyCards, cardErrors, readersRef, saveExecuted, confirmCard, confirmLinkedGroup, confirmBatch, dismissCard,
  } = useCopilotDrawerActions({
    client, userId, messages, setMessages, localFilesRef, executedRef, sync, setBanner, onTasksMutated, t, proposalErrorText,
  });

  const inSidebar = desktopEntryMode === 'sidebar';
  const locked = sending || syncing || busyCards.length > 0;
  const content = (
    <div className="copilot-root" data-ui-root="" data-ui-scene="crisp" data-open={open ? '' : undefined} inert={!open}>
      <div className="copilot-scrim" aria-hidden="true" onClick={onClose} />
      <aside ref={panelRef} className="copilot-panel" role="dialog" aria-label={t('copilotTitle')} tabIndex={-1}
        aria-modal={open && isCompactViewport() ? true : undefined} style={{ paddingBottom: keyboardOffset || undefined }}>
        <CopilotDrawerChrome
          showDesktopModeToggle={showDesktopModeToggle}
          inSidebar={inSidebar}
          onToggleDesktopMode={() => onChangeDesktopEntryMode?.(inSidebar ? 'floating' : 'sidebar')}
          onClose={onClose}
          threads={threads}
          threadId={threadId}
          sending={sending}
          locked={locked}
          deleteArmed={deleteArmed}
          onShowThread={showThread}
          onRemoveThread={() => void removeThread()}
        />
        <div ref={listRef} className="copilot-list" role="log" aria-live="polite" aria-busy={locked}>
          {messages.length === 0 && !outgoing && !syncing && (
            <div className="copilot-empty">
              <h3>{t('copilotEmptyTitle')}</h3><p>{t('copilotEmptyHint')}</p>
              <div className="copilot-empty__asks">{QUICK_ASKS.map(key => (
                <button key={key} type="button" disabled={locked} onClick={() => void send(t(key), [])}>{t(key)}<ArrowUpRight size={15} aria-hidden="true" /></button>
              ))}</div>
            </div>
          )}
          {messages.map((msg, index) => {
            const proposals = msg.proposals && msg.proposals.length > 0 ? msg.proposals : (msg.proposal ? [msg.proposal] : []);
            const src = proposals.length > 0 ? resolveProposalSourceContext(messages, index, localFilesRef.current) : { attachments: [], files: undefined };
            const assigned = proposals.length === 1 && msg.proposal?.imageIndices ? resolveAssignedAttachments(src.attachments, msg.proposal.imageIndices) : null;
            const group = msg.proposalStatus === 'pending' ? pendingReplyGroup(messages, msg) : [];
            const sourceKey = msg.sourceMessageId ?? '';
            return (
              <article key={msg.id} className="copilot-msg" data-role={msg.role}>
                <CopilotThumbs items={msg.attachments.map(({ path, name }) => ({ url: localUrlsRef.current.get(path) ?? signedUrls.get(path), name: name ?? '' }))} />
                {msg.content && <p>{msg.content}</p>}
                {msg.navActions.length > 0 && (
                  <div className="copilot-chips">{msg.navActions.map((action, chip) => (
                    <button key={chip} type="button" disabled={locked} title={`${t('copilotNavChipPrefix')}${action.label}`}
                      onClick={() => { onNavigate?.(action); if (isCompactViewport() || action.route === 'field') onClose(); }}>{action.label}<ArrowUpRight size={14} aria-hidden="true" /></button>
                  ))}</div>
                )}
                {assigned && assigned.length > 0 && msg.proposalStatus === 'pending' && (
                  <CopilotThumbs items={assigned.map(({ path, name }) => ({ url: localUrlsRef.current.get(path) ?? signedUrls.get(path), name: name ?? '' }))} />
                )}
                {proposals.length > 0 && (
                  <CopilotMultiProposalStack
                    readerRef={read => { if (read) readersRef.current.set(msg.id, read); else readersRef.current.delete(msg.id); }}
                    proposals={proposals} status={msg.proposalStatus ?? 'pending'} executedResult={msg.executedResult}
                    events={events} previewEvent={previewEvent} externalJoinedEvent={sourceKey ? sharedJoinedBySource[sourceKey] ?? null : null}
                    onJoinedPropagate={sourceKey ? joined => setSharedJoinedBySource(prev => ({ ...prev, [sourceKey]: joined })) : undefined}
                    hasSourceImages={(assigned ?? src.attachments).length > 0}
                    busy={locked} error={cardErrors[msg.id]} formatError={proposalErrorText}
                    onConfirmSingle={(edited, attach) => confirmCard(msg, src, edited, attach)}
                    onConfirmBatch={(entries, already, rem) => confirmBatch(msg, src, proposals.length, entries, already, rem)}
                    onFinalizePartialBatch={result => saveExecuted(msg.id, msg.threadId, result)}
                    onDismissAll={() => dismissCard(msg)}
                    onJoinEvent={onJoinEvent} onOpenDemandImport={onOpenDemandImport}
                  />
                )}
                {group.length > 1 && group[group.length - 1]!.id === msg.id && (
                  <div className="copilot-batch-head">
                    <span className="copilot-batch-head__meta ui-num">
                      <Layers size={14} aria-hidden="true" />
                      {t('copilotBatchHeader', { booths: group.length, items: group.reduce((s, r) => s + (r.proposal?.items.length ?? 0), 0) })}
                    </span>
                    <Button variant="primary" size="sm" scene="crisp" loading={busyCards.includes(msg.id)} disabled={locked} onClick={() => void confirmLinkedGroup(group)}>
                      {t('copilotConfirmBatch', { count: group.length })}
                    </Button>
                  </div>
                )}
              </article>
            );
          })}
          {outgoing && <article className="copilot-msg" data-role="user" data-pending=""><CopilotThumbs items={outgoing.thumbs} />{outgoing.content && <p>{outgoing.content}</p>}</article>}
          {(sending || syncing) && <div className="copilot-status">{t(sending ? 'copilotThinking' : 'copilotSyncing')}</div>}
        </div>
        {banner && (
          <div className="copilot-banner" role="alert">
            <span>{banner.text}</span>
            {banner.retry && <button type="button" className="copilot-text-btn" disabled={locked} onClick={() => { setBanner(null); banner.retry?.(); }}>{t('commonRetry')}</button>}
            <button type="button" className="copilot-icon-btn" aria-label={t('commonClose')} onClick={() => setBanner(null)}><X size={15} aria-hidden="true" /></button>
          </div>
        )}
        <div className="copilot-foot" onDragOver={event => { if (Array.from(event.dataTransfer?.items ?? []).some(i => i.kind === 'file')) event.preventDefault(); }} onDrop={handleFootDrop}>
          <UnifiedChatComposer className="copilot-composer" scene="crisp" value={text} onChange={setText} onSend={submitComposer} sending={sending}
            canSendOverride={locked ? false : undefined} placeholder={t('copilotComposerPlaceholder')} maxLength={8000} textareaRef={inputRef} onKeyDown={composeKey}
            showAttach maxImages={COPILOT_MAX_IMAGES} onAttachFiles={attachFiles} keepFocusOnActions
            topSlot={
              <CopilotChatImportControl
                disabled={locked} text={text} imageCount={images.length} importedChat={importedChat}
                onAttachImages={attachFiles}
                onApplyImportedChat={parsed => { setImportedChat(parsed); setText(parsed.promptText); inputRef.current?.focus({ preventScroll: true }); }}
                onClearImportedChat={() => { setImportedChat(null); setText(''); }}
                onError={message => setBanner({ text: message })}
              />
            }
            pendingImages={images.map(({ url, file }) => ({ id: url, previewUrl: url, label: file.name, onRemove: () => removeImage(url) }))} />
        </div>
      </aside>
    </div>
  );
  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}
