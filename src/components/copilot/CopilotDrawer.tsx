import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowUpRight, Layers } from 'lucide-react';
import { useFieldDeepMessages } from '../../i18n/field-deep.ts';
import { useLocale } from '../../i18n/index.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import {
  clearAiBulkHandoff, detectBulkHandoffNeed, peekAiBulkHandoff, stageAiBulkHandoff, subscribeAiBulkHandoffConsumed,
} from '../../lib/ai-bulk-handoff.ts';
import {
  COPILOT_HANDOFF_MAX_IMAGES, COPILOT_MAX_IMAGES, deleteCopilotThread, listCopilotMessages, listCopilotThreads, signCopilotAttachmentUrls,
  type CopilotDesktopEntryMode, type CopilotExecutedResult, type CopilotMessage, type CopilotNavAction, type CopilotThread,
} from '../../lib/ai-copilot.ts';
import { isOptimisticCopilotMessage } from '../../lib/copilot-batch-runner.ts';
import { pendingReplyGroup } from '../../lib/copilot-replies.ts';
import { extractBoothCodesFromText, type ParsedChatImport } from '../../lib/copilot-chat-import.ts';
import { Button } from '../../ui/index.ts';
import { UnifiedChatComposer } from '../chat-composer/UnifiedChatComposer.tsx';
import { useChatComposerViewport } from '../chat-composer/useChatComposerViewport.ts';
import { CopilotChatImportControl } from './CopilotChatImportControl.tsx';
import { CopilotDrawerBanner, CopilotDrawerChrome, CopilotDrawerFoot, CopilotEmptyState, CopilotThumbs } from './CopilotDrawerChrome.tsx';
import {
  OTHER_OPEN_LAYERS, SEND_ERRORS, errorCode, hasFinePointer, isCompactViewport,
  matchesMedia, mergeSyncedRows, resolveAssignedAttachments, resolveProposalSourceContext,
} from './copilot-drawer-helpers.ts';
import type { CopilotJoinEventOutcome, CopilotJoinEventRequest, CopilotPreviewEventInfo } from './CopilotJoinGuidance.tsx';
import { CopilotMultiProposalStack } from './CopilotMultiProposalStack.tsx';
import { CopilotProgressCard } from './CopilotProgressCard.tsx';
import { COPILOT_PROPOSAL_ERRORS, type CopilotEventOption } from './CopilotProposalCard.tsx';
import { useCopilotDrawerActions } from './useCopilotDrawerActions.ts';
import { useCopilotSendFlow, type CopilotBanner, type PendingImage } from './useCopilotSendFlow.ts';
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
  const [syncing, setSyncing] = useState(false);
  const [banner, setBanner] = useState<CopilotBanner | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [signedUrls, setSignedUrls] = useState<ReadonlyMap<string, string>>(new Map());
  const [sharedJoinedBySource, setSharedJoinedBySource] = useState<Readonly<Record<string, CopilotEventOption>>>({});
  const panelRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const loadRef = useRef<AbortController | null>(null);
  const syncRevisionRef = useRef(0);
  const textRef = useRef(text);
  textRef.current = text;
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const pendingHandoffRef = useRef<{ id: string; text: string; urls: string[] } | null>(null);
  const lastConsumedHandoffIdRef = useRef<string | null>(null);
  const objectUrlsRef = useRef(new Set<string>());
  const localUrlsRef = useRef(new Map<string, string>());
  const localFilesRef = useRef(new Map<string, File[]>());
  const executedRef = useRef(new Map<string, Partial<CopilotMessage>>());
  const activeThreadIdRef = useRef<string | null>(threadId);
  activeThreadIdRef.current = threadId;
  const effectivePreviewEventId = activeEventId ? null : (previewEventId ?? previewEvent?.eventId ?? null);
  const { keyboardOffset } = useChatComposerViewport({ enabled: open, containerRef: panelRef, targetRef: panelRef });
  const sendErrorText = (cause: unknown) => t(SEND_ERRORS[errorCode(cause)] ?? 'copilotErrGeneric');
  const {
    send, cancelSend, cancelling, sending, sendingRef, outgoing, progress,
    hasPendingFailedSaves, retryingFailedSaves, retryFailedSaves, prunePersistedFailedSaves, clearThreadFailedSaves,
  } = useCopilotSendFlow({
    client, userId, activeTeamId, activeEventId, effectivePreviewEventId, locale,
    threads, threadId, messages, setThreads, setThreadId, setMessages, setText, setImages, setBanner,
    activeThreadIdRef, localFilesRef, localUrlsRef, sendErrorText,
  });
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
    const rev = ++syncRevisionRef.current;
    const isStale = () => signal.aborted || syncRevisionRef.current !== rev;
    setSyncing(true);
    try {
      const list = await listCopilotThreads(client, userId, 30, signal);
      const next = (list.find(item => item.id === preferred) ?? list[0])?.id ?? null;
      const rows = next ? await listCopilotMessages(client, userId, next, 60, signal) : [];
      if (isStale()) return;
      setThreads(list); setThreadId(next);
      const fresh = rows.map(row => ({ ...row, ...executedRef.current.get(row.id) }));
      const unsavedIds = next ? prunePersistedFailedSaves(next, fresh) : undefined;
      setMessages(prev => mergeSyncedRows(fresh, prev, next, sendingRef.current, unsavedIds));
    } catch (cause) {
      if (!isStale()) setBanner({ text: sendErrorText(cause), retry: () => void sync(preferred) });
    } finally {
      if (!isStale()) setSyncing(false);
    }
  }
  useEffect(() => {
    // Closing aborts a sync without clearing its flag, so a reopen during a run has to clear it here.
    if (open && sendingRef.current) setSyncing(false);
    else if (open) void sync(threadId);
    return () => loadRef.current?.abort();
  }, [open, client]);
  useEffect(() => () => {
    // Field → Tasks unmounts this drawer before the destination can consume its files.
    objectUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
  }, []);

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

  // Runs when content arrives, never on a percentage tick, so earlier batch cards stay readable during a run.
  const hasProgress = Boolean(progress);
  useEffect(() => {
    const list = listRef.current;
    const last = list?.lastElementChild;
    const beforeProgress = hasProgress ? last?.previousElementSibling : null;
    const target = beforeProgress?.getAttribute('data-role') === 'assistant' ? beforeProgress : last;
    if (!list || !(target instanceof HTMLElement)) return;
    const smooth = sendingRef.current && !matchesMedia('(prefers-reduced-motion: reduce)');
    list.scrollTo({ top: target.offsetTop - 12, behavior: smooth ? 'smooth' : 'auto' });
  }, [open, messages.length, outgoing, hasProgress]);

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
      clearThreadFailedSaves(threadId);
      for (const msg of messages) {
        localFilesRef.current.delete(msg.id);
        for (const att of msg.attachments) {
          const url = localUrlsRef.current.get(att.path);
          localUrlsRef.current.delete(att.path);
          if (url && !imagesRef.current.some(item => item.url === url)) releaseUrl(url);
        }
      }
      setThreadId(null); setMessages([]); await sync(null);
    } catch (cause) {
      setBanner({ text: sendErrorText(cause) }); setSyncing(false);
    }
  }
  /** One run takes 8 images. The rest of the room is for a handoff to the Tasks page. */
  function attachFiles(files: File[]) {
    const room = Math.max(0, COPILOT_HANDOFF_MAX_IMAGES - images.length);
    if (files.length > room) setBanner({ text: tComposer('uccMaxImagesTitle', { max: COPILOT_HANDOFF_MAX_IMAGES }) });
    const added = files.slice(0, room).map(file => ({ file, url: URL.createObjectURL(file) }));
    added.forEach(({ url }) => objectUrlsRef.current.add(url));
    setImages(prev => [...prev, ...added].slice(0, COPILOT_HANDOFF_MAX_IMAGES));
  }
  /** Images restored after a cancel share their URL with the saved message's thumbnail, so revoke only the last use. */
  function releaseUrl(url: string) {
    if ([...localUrlsRef.current.values()].includes(url)) return;
    URL.revokeObjectURL(url); objectUrlsRef.current.delete(url);
  }
  function removeImage(url: string) {
    releaseUrl(url);
    setImages(prev => prev.filter(item => item.url !== url));
  }
  const bulkHandoffNeed = useMemo(() => {
    const detectedBoothCount = importedChat?.detectedBoothCodes.length || (text.trim() ? extractBoothCodesFromText(text).length : 0);
    return detectBulkHandoffNeed({ text, imageCount: images.length, detectedBoothCount });
  }, [text, images.length, importedChat]);
  function dropPendingHandoff() {
    const id = pendingHandoffRef.current?.id;
    if (id && peekAiBulkHandoff()?.id === id) clearAiBulkHandoff();
    pendingHandoffRef.current = null;
  }
  useEffect(() => { dropPendingHandoff(); }, [text, images, importedChat]);
  useEffect(() => subscribeAiBulkHandoffConsumed(consumed => {
    lastConsumedHandoffIdRef.current = consumed.id;
    const pending = pendingHandoffRef.current;
    if (pending?.id !== consumed.id) return;
    pendingHandoffRef.current = null;
    const sameUrls = imagesRef.current.length === pending.urls.length && imagesRef.current.every((item, i) => item.url === pending.urls[i]);
    if (textRef.current !== pending.text || !sameUrls) return;
    pending.urls.forEach(releaseUrl);
    setText(''); setImages([]); setImportedChat(null);
    if (isCompactViewport()) closeRef.current();
  }), []);

  function handleBulkHandoff() {
    if (sendingRef.current || locked) return;
    const target = !effectivePreviewEventId && events.find(item => item.joined !== false && item.canManage
      && (!activeTeamId || item.teamId === activeTeamId) && (!activeEventId || item.id === activeEventId));
    if (!target) { dropPendingHandoff(); setBanner({ text: t(effectivePreviewEventId ? 'copilotJoinRequired' : 'copilotProposalErrNoPermission') }); return; }
    const { teamId, id: eventId } = target;
    const urls = images.map(item => item.url);
    const staged = stageAiBulkHandoff({
      userId, source: 'copilot_drawer', reason: bulkHandoffNeed.reason ?? 'manual', teamId, eventId,
      text, files: images.map(item => item.file), importedChat, overrideCustomerName: importedChat?.overrideCustomerName ?? null,
    }, client.auth);
    if (lastConsumedHandoffIdRef.current === staged.id) {
      pendingHandoffRef.current = null;
      urls.forEach(releaseUrl);
      setText(''); setImages([]); setImportedChat(null);
      if (isCompactViewport()) closeRef.current();
    } else {
      pendingHandoffRef.current = { id: staged.id, text, urls };
    }
    onNavigate?.({ label: t('copilotBulkHandoffNavLabel'), route: 'tasks', teamId, eventId });
  }

  function submitComposer() {
    if (sendingRef.current || locked || (!text.trim() && images.length === 0)) return;
    if (images.length > COPILOT_MAX_IMAGES) return;
    dropPendingHandoff();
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
        <div ref={listRef} className="copilot-list" role="log" aria-live="polite" aria-busy={syncing}>
          {messages.length === 0 && !outgoing && !syncing && <CopilotEmptyState disabled={locked} onAsk={question => void send(question, [])} />}
          {messages.map((msg, index) => {
            const proposals = msg.proposals && msg.proposals.length > 0 ? msg.proposals : (msg.proposal ? [msg.proposal] : []);
            const src = proposals.length > 0 ? resolveProposalSourceContext(messages, index, localFilesRef.current) : { attachments: [], files: undefined };
            const assigned = proposals.length === 1 && msg.proposal?.imageIndices ? resolveAssignedAttachments(src.attachments, msg.proposal.imageIndices) : null;
            const group = msg.proposalStatus === 'pending' ? pendingReplyGroup(messages, msg) : [];
            const sourceKey = msg.sourceMessageId ?? '';
            // One reply is saved as one message per booth, so its cards are numbered and folded across messages.
            const siblings = sourceKey ? messages.filter(row => row.role === 'assistant' && row.sourceMessageId === sourceKey && row.proposal) : [];
            const optimistic = isOptimisticCopilotMessage(msg);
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
                    client={client} userId={userId}
                    indexLabel={siblings.length > 1 ? t('copilotBatchBoothLabel', { index: siblings.indexOf(msg) + 1 }) : undefined}
                    defaultExpanded={siblings.length > 1 && group.length > 0 ? group[0]!.id === msg.id : undefined}
                    proposals={proposals} status={msg.proposalStatus ?? 'pending'} executedResult={msg.executedResult}
                    events={events} previewEvent={previewEvent} externalJoinedEvent={sourceKey ? sharedJoinedBySource[sourceKey] ?? null : null}
                    onJoinedPropagate={sourceKey ? joined => setSharedJoinedBySource(prev => ({ ...prev, [sourceKey]: joined })) : undefined}
                    hasSourceImages={(assigned ?? src.attachments).length > 0}
                    busy={syncing || busyCards.length > 0 || optimistic} error={cardErrors[msg.id]} formatError={proposalErrorText}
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
                    <Button variant="primary" size="sm" scene="crisp" loading={busyCards.includes(msg.id)} disabled={locked || group.some(isOptimisticCopilotMessage)} onClick={() => void confirmLinkedGroup(group)}>
                      {t('copilotConfirmBatch', { count: group.length })}
                    </Button>
                  </div>
                )}
              </article>
            );
          })}
          {outgoing && <article className="copilot-msg" data-role="user" data-pending=""><CopilotThumbs items={outgoing.thumbs} />{outgoing.content && <p>{outgoing.content}</p>}</article>}
          {(syncing || (sending && !progress)) && <div className="copilot-status">{t(syncing ? 'copilotSyncing' : 'copilotThinking')}</div>}
          {progress && <CopilotProgressCard progress={progress} onCancel={cancelSend} cancelling={cancelling} />}
        </div>
        <CopilotDrawerBanner banner={banner} locked={locked} onDismiss={() => setBanner(null)}
          unsavedReply={hasPendingFailedSaves} savingReply={retryingFailedSaves} onSaveReply={() => void retryFailedSaves()} />
        <CopilotDrawerFoot>
          <UnifiedChatComposer className="copilot-composer" scene="crisp" value={text} onChange={value => { setText(value); if (importedChat) setImportedChat(null); }} onSend={submitComposer} sending={sending}
            canSendOverride={locked || bulkHandoffNeed.mustHandoff ? false : undefined}
            placeholder={t('copilotComposerPlaceholder')} maxLength={8000} textareaRef={inputRef} onKeyDown={composeKey}
            showAttach maxImages={COPILOT_HANDOFF_MAX_IMAGES} onAttachFiles={attachFiles} keepFocusOnActions
            topSlot={
              <CopilotChatImportControl
                disabled={locked} text={text} imageCount={images.length} importedChat={importedChat}
                bulkHandoffNeed={bulkHandoffNeed} onTriggerBulkHandoff={handleBulkHandoff} onContinueInDrawer={submitComposer}
                onApplyImportedChat={parsed => { setImportedChat(parsed); setText(parsed.promptText); inputRef.current?.focus({ preventScroll: true }); }}
                onClearImportedChat={() => { dropPendingHandoff(); setImportedChat(null); setText(''); }}
                onError={message => setBanner({ text: message })}
              />
            }
            pendingImages={images.map(({ url, file }) => ({ id: url, previewUrl: url, label: file.name, onRemove: () => removeImage(url) }))} />
        </CopilotDrawerFoot>
      </aside>
    </div>
  );
  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}
