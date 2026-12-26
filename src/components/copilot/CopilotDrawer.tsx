import { useEffect, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowUpRight, X } from 'lucide-react';
import { useFieldDeepMessages } from '../../i18n/field-deep.ts';
import { useLocale } from '../../i18n/index.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import { confirmCopilotProposalBatch, packProposalsForStorage, type BatchProposalEntryInput } from '../../lib/ai-copilot-batch.ts';
import { confirmCopilotProposalAtomically } from '../../lib/ai-copilot-exec.ts';
import {
  COPILOT_IMAGE_BUCKET, COPILOT_MAX_IMAGES, appendCopilotMessage, createCopilotThread, deleteCopilotThread,
  invokeSokubuyCopilot, listCopilotMessages, listCopilotThreads, signCopilotAttachmentUrls, updateCopilotProposalStatus,
  uploadCopilotAttachment, type CopilotDesktopEntryMode, type CopilotExecutedResult, type CopilotMessage,
  type CopilotNavAction, type CopilotProposal, type CopilotThread,
} from '../../lib/ai-copilot.ts';
import { parseImportedChatFile, type ParsedChatImport } from '../../lib/copilot-chat-import.ts';
import { UnifiedChatComposer } from '../chat-composer/UnifiedChatComposer.tsx';
import { useChatComposerViewport } from '../chat-composer/useChatComposerViewport.ts';
import { CopilotChatImportControl } from './CopilotChatImportControl.tsx';
import { CopilotDrawerChrome, CopilotThumbs, type CopilotThumbItem } from './CopilotDrawerChrome.tsx';
import {
  CHAT_EXT_RE, OTHER_OPEN_LAYERS, QUICK_ASKS, SEND_ERRORS,
  appendCopilotUserMessageCompat, errorCode, hasFinePointer, isCompactViewport, resolveProposalSourceContext,
} from './copilot-drawer-helpers.ts';
import type { CopilotJoinEventOutcome, CopilotJoinEventRequest, CopilotPreviewEventInfo } from './CopilotJoinGuidance.tsx';
import { CopilotMultiProposalStack } from './CopilotMultiProposalStack.tsx';
import { COPILOT_PROPOSAL_ERRORS, type CopilotEventOption } from './CopilotProposalCard.tsx';
import './copilot-drawer.css';

export type CopilotDrawerProps = {
  open: boolean; onClose: () => void; client: SupabaseClient; userId: string;
  activeTeamId?: string | null; activeEventId?: string | null;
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
  open, onClose, client, userId, activeTeamId = null, activeEventId = null, previewEvent = null,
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
  const [busyCards, setBusyCards] = useState<readonly string[]>([]);
  const [cardErrors, setCardErrors] = useState<Readonly<Record<string, string | null>>>({});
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
  const busyCardsRef = useRef(new Set<string>());
  const executedRef = useRef(new Map<string, Partial<CopilotMessage>>());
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

  const unsignedPaths = messages.flatMap(item => item.attachments.map(file => file.path))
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
    loadRef.current?.abort();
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

  async function requestReply(id: string, message: string, inline: InlineImages, history: History) {
    markSending(true); setBanner(null);
    try {
      const res = await invokeSokubuyCopilot(client, userId, {
        message, images: inline, history, activeTeamId, activeEventId: activeEventId ?? previewEvent?.eventId ?? null, locale,
      });
      const list = res.proposals && res.proposals.length > 0 ? res.proposals : (res.proposal ? [res.proposal] : []);
      const storedProposal = packProposalsForStorage(list);
      const saved = await appendCopilotMessage(client, userId, {
        threadId: id, role: 'assistant', content: res.reply, navActions: res.navActions,
        proposal: storedProposal, proposalStatus: storedProposal ? 'pending' : null,
      });
      setMessages(prev => [...prev, { ...saved, ...(list.length > 0 ? { proposals: list, proposal: list[0]! } : {}) }]);
    } catch (cause) {
      setBanner({ text: sendErrorText(cause), retry: () => void requestReply(id, message, inline, history) });
    } finally {
      markSending(false);
    }
  }
  async function send(raw: string, picked: PendingImage[]) {
    const content = raw.trim();
    const history = messages.filter(item => item.content.trim()).slice(-10).map(item => ({ role: item.role, content: item.content }));
    markSending(true); setBanner(null);
    setOutgoing({ content, thumbs: picked.map(({ url, file }) => ({ url, name: file.name })) });
    try {
      const thread = threads.find(item => item.id === threadId)
        ?? await createCopilotThread(client, userId, { activeTeamId, activeEventId: activeEventId ?? previewEvent?.eventId ?? null });
      setThreadId(thread.id);
      setThreads(prev => [thread, ...prev.filter(item => item.id !== thread.id)]);
      const uploads = await Promise.all(picked.map(({ file }) => uploadCopilotAttachment(client, userId, thread.id, file)));
      const attachments = uploads.map(({ attachment }) => ({ ...attachment, bucket: COPILOT_IMAGE_BUCKET }));
      const saved = await appendCopilotUserMessageCompat(client, userId, { threadId: thread.id, content, attachments });
      localFilesRef.current.set(saved.id, picked.map(({ file }) => file));
      picked.forEach(({ url }, index) => localUrlsRef.current.set(attachments[index]!.path, url));
      setMessages(prev => [...prev, saved]);
      setThreads(prev => prev.map(item => (item.id === thread.id ? { ...item, title: saved.threadTitle ?? item.title } : item)));
      setOutgoing(null);
      await requestReply(thread.id, content, uploads.map(({ inlineImage }) => inlineImage), history);
    } catch (cause) {
      setText(prev => prev || raw); setImages(prev => (prev.length > 0 ? prev : picked));
      setBanner({ text: sendErrorText(cause) }); setOutgoing(null); markSending(false);
    }
  }
  function submitComposer() {
    if (sendingRef.current || syncing || (!text.trim() && images.length === 0)) return;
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

  const patchMessage = (id: string, patch: Partial<CopilotMessage>) =>
    setMessages(prev => prev.map(item => (item.id === id ? { ...item, ...patch } : item)));
  async function runCardAction(msgId: string, action: () => Promise<void>) {
    if (busyCardsRef.current.has(msgId)) return;
    busyCardsRef.current.add(msgId); setBusyCards(prev => [...prev, msgId]);
    setCardErrors(prev => ({ ...prev, [msgId]: null }));
    try { await action(); }
    catch (cause) { setCardErrors(prev => ({ ...prev, [msgId]: proposalErrorText(cause) })); }
    finally { busyCardsRef.current.delete(msgId); setBusyCards(prev => prev.filter(id => id !== msgId)); }
  }
  async function saveExecuted(id: string, thread: string, result: CopilotExecutedResult, patchLocal = false) {
    try {
      await updateCopilotProposalStatus(client, userId, id, 'executed', result);
      if (patchLocal) { const p: Partial<CopilotMessage> = { proposalStatus: 'executed', executedResult: result }; executedRef.current.set(id, p); patchMessage(id, p); }
    } catch (cause) {
      if ((cause as { code?: string })?.code === 'PT409') { void sync(thread); return; }
      setBanner({ text: t('copilotErrGeneric'), retry: () => void saveExecuted(id, thread, result, patchLocal) });
    }
  }
  type SourceCtx = { attachments: CopilotMessage['attachments']; files: File[] | undefined };
  const confirmCard = (msg: CopilotMessage, src: SourceCtx, edited: CopilotProposal, attachCatalogImages: boolean) =>
    runCardAction(msg.id, async () => {
      const outcome = await confirmCopilotProposalAtomically({
        client, userId, messageId: msg.id, proposal: edited, sourceFiles: src.files, sourceAttachments: src.attachments, attachCatalogImages,
      });
      if (outcome.status === 'already_resolved') { patchMessage(msg.id, { proposalStatus: outcome.proposalStatus, executedResult: outcome.executedResult }); return; }
      if (outcome.status === 'in_progress') { setBanner({ text: t('copilotSyncing') }); void sync(msg.threadId); return; }
      const patch: Partial<CopilotMessage> = { proposal: edited, proposalStatus: 'executed', executedResult: outcome.executedResult };
      executedRef.current.set(msg.id, patch); patchMessage(msg.id, patch);
      if (outcome.statusSaveError) {
        if ((outcome.statusSaveError as { code?: string })?.code === 'PT409') void sync(msg.threadId);
        else setBanner({ text: t('copilotErrGeneric'), retry: () => void saveExecuted(msg.id, msg.threadId, outcome.executedResult) });
      }
      onTasksMutated?.(outcome.executedResult);
    });
  const confirmBatch = async (msg: CopilotMessage, src: SourceCtx, totalProposalCount: number, entries: readonly BatchProposalEntryInput[], alreadyExecuted: readonly CopilotExecutedResult[], remainingPendingAfter: number) => {
    const res = await confirmCopilotProposalBatch({
      client, userId, messageId: msg.id, totalProposalCount, remainingPendingAfter, entries, alreadyExecuted, sourceFiles: src.files, sourceAttachments: src.attachments,
    });
    if (res.inProgress) { setBanner({ text: t('copilotSyncing') }); void sync(msg.threadId); return res; }
    if (res.combinedResult) {
      if (res.messageFinalized) { const p: Partial<CopilotMessage> = { proposalStatus: 'executed', executedResult: res.combinedResult }; executedRef.current.set(msg.id, p); patchMessage(msg.id, p); }
      if (res.statusSaveError) setBanner({ text: t('copilotErrGeneric'), retry: () => void saveExecuted(msg.id, msg.threadId, res.combinedResult!, true) });
      onTasksMutated?.(res.combinedResult);
    }
    return res;
  };
  const dismissCard = (msg: CopilotMessage) => runCardAction(msg.id, async () => {
    try {
      const updated = await updateCopilotProposalStatus(client, userId, msg.id, 'dismissed', null);
      patchMessage(msg.id, { proposalStatus: updated.proposalStatus, executedResult: updated.executedResult });
    } catch (cause) { if ((cause as { code?: string })?.code === 'PT409') void sync(msg.threadId); else throw cause; }
  });

  const inSidebar = desktopEntryMode === 'sidebar';
  const locked = sending || syncing;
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
            return (
              <article key={msg.id} className="copilot-msg" data-role={msg.role}>
                <CopilotThumbs items={msg.attachments.map(({ path, name }) => ({ url: localUrlsRef.current.get(path) ?? signedUrls.get(path), name: name ?? '' }))} />
                {msg.content && <p>{msg.content}</p>}
                {msg.navActions.length > 0 && (
                  <div className="copilot-chips">{msg.navActions.map((action, chip) => (
                    <button key={chip} type="button" title={`${t('copilotNavChipPrefix')}${action.label}`}
                      onClick={() => { onNavigate?.(action); if (isCompactViewport() || action.route === 'field') onClose(); }}>{action.label}<ArrowUpRight size={14} aria-hidden="true" /></button>
                  ))}</div>
                )}
                {proposals.length > 0 && (
                  <CopilotMultiProposalStack
                    proposals={proposals} status={msg.proposalStatus ?? 'pending'} executedResult={msg.executedResult}
                    events={events} previewEvent={previewEvent} hasSourceImages={src.attachments.length > 0}
                    busy={busyCards.includes(msg.id)} error={cardErrors[msg.id]} formatError={proposalErrorText}
                    onConfirmSingle={(edited, attach) => confirmCard(msg, src, edited, attach)}
                    onConfirmBatch={(entries, already, rem) => confirmBatch(msg, src, proposals.length, entries, already, rem)}
                    onFinalizePartialBatch={result => saveExecuted(msg.id, msg.threadId, result, true)}
                    onDismissAll={() => dismissCard(msg)}
                    onJoinEvent={onJoinEvent} onOpenDemandImport={onOpenDemandImport}
                  />
                )}
              </article>
            );
          })}
          {outgoing && <article className="copilot-msg" data-role="user" data-pending=""><CopilotThumbs items={outgoing.thumbs} />{outgoing.content && <p>{outgoing.content}</p>}</article>}
          {locked && <div className="copilot-status">{t(sending ? 'copilotThinking' : 'copilotSyncing')}</div>}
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
            canSendOverride={syncing ? false : undefined} placeholder={t('copilotComposerPlaceholder')} maxLength={8000} textareaRef={inputRef} onKeyDown={composeKey}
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
