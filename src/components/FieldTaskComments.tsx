import { ImageHdToggle } from './ImageHdToggle.tsx';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MessageCircle, Pencil, RefreshCw, TriangleAlert } from 'lucide-react';
import { checkFieldChatImageInput, fieldChatImageInputTypes } from '../lib/field-chat.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import {
  downloadFieldTaskCommentImage, FIELD_TASK_COMMENT_MAX_IMAGES, FIELD_TASK_COMMENT_MAX_LENGTH, FIELD_TASK_COMMENT_PAGE_SIZE,
  FieldTaskCommentError, isCommentDraftDirty, loadFieldBoothComments, loadFieldTaskComment, loadFieldTaskComments, loadFieldTaskCommentTargets, subscribeFieldTaskCommentSaves, writeFieldTaskComment,
  type FieldTaskComment, type FieldTaskCommentScope, type FieldTaskCommentTargets, type FieldTaskCommentWrite,
} from '../lib/field-task-comments.ts';
import { addCommentImage, retrieveCommentImage, retryCommentImage, type CommentImageJob } from '../lib/field-comment-image-outbox.ts';
import { findFieldChatMentions } from '../lib/field-chat-hall-mentions.ts';
import { useFieldCommentImages } from './useFieldCommentImages.ts';
import { operationId } from '../lib/id.ts';
import { endsAuthorGroup } from '../lib/field-chat-scroll.ts';
import FieldMessageBubble, { useFieldMessageJstNow } from './FieldMessageBubble.tsx';
import { formatFieldMessageTime } from '../lib/field-message-time.ts';
import FieldChatAvatar from './FieldChatAvatar.tsx';
import FieldAttachmentGallery from './FieldAttachmentGallery.tsx';
import FieldComposerMentionPopup from './FieldComposerMentionPopup.tsx';
import { useReverseSwipeDismissKeyboard } from './useFieldComposerMotion.ts';
import {
  extractClipboardImageFiles,
  UnifiedChatComposer,
  type UnifiedComposerAttachCommand,
  type UnifiedComposerAttachMeta,
  type UnifiedComposerPendingImage,
} from './chat-composer/index.ts';
import { computeAtButtonInsertion, findComposerQuery, type ComposerQuery } from '../lib/field-composer-motion.ts';
import {
  createFieldChatBoothIndex, filterFieldChatBooths, resolveFieldChatBooth, type FieldChatBooth,
} from '../lib/field-chat-booths.ts';
import {
  createOptimisticSendEntry, markOptimisticSendFailed, markOptimisticSendRetrying, reconcileOptimisticSendEntries,
  type OptimisticSendEntry,
} from '../lib/field-chat-send-state.ts';
import { getLocale } from '../i18n/index.ts';
import { getFieldDeepTranslator, useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-chat.css';
import './field-task-comments.css';

type Props = FieldTaskCommentScope & {
  client: SupabaseClient;
  canWrite?: boolean;
  assignmentEnabled?: boolean;
  focusCommentId?: string;
  focusTaskId?: string;
  taskIds?: readonly string[];
  autoFocusComposer?: boolean;
  imageJobs?: readonly CommentImageJob[];
  focusImageFailure?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  /** Booth catalog for `@@` booth references; selecting one inserts its plain code. */
  booths?: readonly FieldChatBooth[];
  onSearchBooths?: (query: string, signal: AbortSignal) => Promise<readonly FieldChatBooth[]>;
  eventDay?: string | null;
  preferredBoothMapId?: string;
};

type Mention = { kind: 'member' | 'hall' | 'all'; id: string; label: string; hint?: string };
type BoothContext = {
  booths?: readonly FieldChatBooth[];
  onSearchBooths?: (query: string, signal: AbortSignal) => Promise<readonly FieldChatBooth[]>;
  eventDay?: string | null;
  preferredBoothMapId?: string;
};
type NewCommentMeta = { mentionLabels: readonly string[]; scope: FieldTaskCommentScope };
/** `rejected` marks a draft the server refused: replaying it cannot succeed, so the row offers 恢复 instead of 重试. */
type OptimisticCommentPayload = NewCommentMeta & { draft: FieldTaskCommentWrite; rejected?: boolean };
type OptimisticCommentStore = { entries: OptimisticSendEntry[]; payloads: Map<string, OptimisticCommentPayload> };
const emptyBooths: readonly FieldChatBooth[] = [];
const boothChoiceStep = 50;
const noIds: ReadonlySet<string> = new Set();
/** Long enough for the 220ms rise to finish, short enough that reopening the sheet does not replay it. */
const enterHoldMs = 700;
const enterBurstLimit = 6;
const commentDeadlineMs = 45_000;
/**
 * Unresolved new comments outlive the drawer: closing a task or booth sheet unmounts the thread,
 * and reopening it must bring the rows back as recoverable instead of silently dropping them.
 * Keyed per account and task set; an entry leaves once nothing is pending or access is denied.
 */
const commentOptimisticStores = new Map<string, OptimisticCommentStore>();
/** A write whose request was cut off has an unknown outcome; it waits as a failed row for the same-operation retry. */
function settleUnconfirmedComments(entries: readonly OptimisticSendEntry[]) {
  const unconfirmedMessage = getFieldDeepTranslator(getLocale())('commentUnconfirmed');
  let next = [...entries];
  for (const entry of entries) {
    if (entry.status === 'sending') next = markOptimisticSendFailed(next, entry.operationId, unconfirmedMessage);
  }
  return next;
}

function byTime(a: FieldTaskComment, b: FieldTaskComment) {
  return Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
    (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id.localeCompare(b.id));
}

function errorText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function mentionOptions(targets: FieldTaskCommentTargets | undefined, userId: string, allMembersLabel: string): Mention[] {
  const allMembers: Mention = { kind: 'all', id: 'all', label: allMembersLabel };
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

function isExistingMention(mention: Mention, comment: FieldTaskComment) {
  if (mention.kind === 'all') return comment.mentionAll;
  return (mention.kind === 'member' ? comment.mentionUserIds : comment.mentionHallIds).includes(mention.id);
}

function CommentComposer({ assignmentEnabled, client, scope, boothScope, editing, restored, lifetime, autoFocus, suspended = false, dismissSignal = 0,
  booths = emptyBooths, onSearchBooths, eventDay, preferredBoothMapId, onCancel, onSaved, onDenied, onDirtyChange, onSubmitNew }: BoothContext & {
  assignmentEnabled: boolean;
  client: SupabaseClient;
  scope: FieldTaskCommentScope;
  boothScope: boolean;
  editing?: FieldTaskComment;
  restored?: FieldTaskCommentWrite;
  lifetime: AbortSignal | undefined;
  autoFocus?: boolean;
  /** The new-comment composer stays mounted but hidden while another comment is edited. */
  suspended?: boolean;
  /** Incremented when a reverse-swipe dismisses the comment keyboard so any open candidate popup closes too. */
  dismissSignal?: number;
  onCancel: () => void;
  onSaved: (comment: FieldTaskComment) => void;
  onDenied: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** New text comments hand off here: the thread shows them at once and owns the write and its retry. */
  onSubmitNew?: (draft: FieldTaskCommentWrite, meta: NewCommentMeta) => void;
}) {
  const { t } = useFieldDeepMessages();
  const tRef = useRef(t);
  tRef.current = t;
  const allMembersLabel = t('chatMentionAll');
  const commentAttachMenuActions = useMemo<readonly UnifiedComposerAttachCommand[]>(() => [
    { id: 'hd', label: t('chatAttachHd'), icon: 'hd', picker: 'hd' },
    { id: 'camera', label: t('chatAttachCamera'), icon: 'camera', picker: 'camera' },
    { id: 'album', label: t('chatAttachAlbum'), icon: 'album', picker: 'album' },
  ], [t]);
  const [body, setBody] = useState(restored?.body ?? editing?.body ?? '');
  const [keptImages, setKeptImages] = useState<readonly string[]>(restored?.keptImages ?? editing?.images ?? []);
  const [hdImages, setHdImages] = useState(Boolean(restored?.hdImages));
  const [files, setFiles] = useState<readonly File[]>(restored?.files ?? []);
  const [targets, setTargets] = useState<FieldTaskCommentTargets>();
  const [selected, setSelected] = useState<Mention[]>([]);
  const [query, setQuery] = useState<ComposerQuery>();
  const [boothIndex, setBoothIndex] = useState(-1);
  const [boothLimit, setBoothLimit] = useState(boothChoiceStep);
  const boothListId = useId();
  const [pending, setPending] = useState<FieldTaskCommentWrite>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [targetError, setTargetError] = useState('');
  const [targetsLoading, setTargetsLoading] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const sendLock = useRef(false);
  const targetsLock = useRef(false);
  const targetsCheckedAt = useRef(0);
  const composing = useRef(false);
  const suppressImeEnter = useRef(0);
  const suppressCandidateSubmitUntil = useRef(0);
  const allowNewline = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const chooseBoothFromKeyboard = useRef<() => boolean>(() => false);
  // Keyboard sends (Enter, virtual-keyboard line breaks) reach the latest submit through this ref.
  const submitRef = useRef<(fromSendButton: boolean) => void>(() => {});
  // Local previews for staged uploads; every URL is revoked once its file leaves the draft or the composer unmounts.
  const filePreviewStore = useRef(new Map<File, string>());
  const [filePreviews, setFilePreviews] = useState<ReadonlyMap<File, string>>(() => new Map());
  const fileKeys = useRef(new WeakMap<File, string>());
  useEffect(() => {
    const store = filePreviewStore.current;
    const staged = new Set(files);
    for (const [file, url] of store) {
      if (staged.has(file)) continue;
      URL.revokeObjectURL(url);
      store.delete(file);
    }
    if (typeof URL.createObjectURL === 'function') {
      for (const file of files) if (!store.has(file)) store.set(file, URL.createObjectURL(file));
    }
    setFilePreviews(new Map(store));
  }, [files]);
  useEffect(() => {
    const store = filePreviewStore.current;
    return () => {
      for (const url of store.values()) URL.revokeObjectURL(url);
      store.clear();
    };
  }, []);
  const options = useMemo(() => mentionOptions(targets, scope.userId, allMembersLabel), [targets, scope.userId, allMembersLabel]);
  const imageCount = keptImages.length + files.length;
  const disabled = Boolean(pending);
  const [remoteBooths, setRemoteBooths] = useState<readonly FieldChatBooth[]>(emptyBooths);
  const boothQueryText = query?.kind === 'booth' ? query.text.trim() : '';
  useEffect(() => {
    if (!boothQueryText || !onSearchBooths) {
      setRemoteBooths(emptyBooths);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void onSearchBooths(boothQueryText, controller.signal).then(found => {
        if (!controller.signal.aborted) setRemoteBooths(found);
      }).catch(() => { /* Keep local booth suggestions available when remote search fails. */ });
    }, 160);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [boothQueryText, onSearchBooths]);
  const mergedBooths = useMemo(() => remoteBooths.length ? [...remoteBooths, ...booths] : booths, [booths, remoteBooths]);
  const boothsEnabled = mergedBooths.length > 0 || Boolean(onSearchBooths);
  const boothLookup = useMemo(() => createFieldChatBoothIndex(mergedBooths), [mergedBooths]);
  const filteredBooths = useMemo(() => query?.kind === 'booth'
    ? filterFieldChatBooths(boothLookup, query.text, { eventDay, mapId: preferredBoothMapId }, boothLimit + 1) : [],
  [boothLookup, query, eventDay, preferredBoothMapId, boothLimit]);
  const boothChoices = filteredBooths.slice(0, boothLimit);
  const hasMoreBooths = filteredBooths.length > boothLimit;
  const dirty = isCommentDraftDirty({ body, keptImages, files }, editing);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    if (autoFocus) input.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  useEffect(() => {
    if (dismissSignal > 0) setQuery(undefined);
  }, [dismissSignal]);
  useEffect(() => {
    const composer = input.current;
    if (!composer) return;
    // Mobile keyboards label their return key "send"; UnifiedChatComposer has no prop for it.
    composer.enterKeyHint = 'send';
    function onLineBreak(event: InputEvent) {
      if (event.defaultPrevented || !event.cancelable || event.isComposing || composing.current ||
        (event.inputType !== 'insertLineBreak' && event.inputType !== 'insertParagraph')) return;
      if (allowNewline.current) { allowNewline.current = false; return; }
      event.preventDefault();
      if (performance.now() < suppressImeEnter.current) return;
      if (chooseBoothFromKeyboard.current()) {
        suppressImeEnter.current = performance.now() + 120;
        suppressCandidateSubmitUntil.current = performance.now() + 120;
        return;
      }
      submitRef.current(false);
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
      else setTargetError(tRef.current('chatMentionLoadError'));
    }).finally(() => {
      targetsLock.current = false;
      if (!lifetime.aborted) setTargetsLoading(false);
    });
  }, [client, scope, lifetime, onDenied]);
  useEffect(() => {
    if (editing?.mentionUserIds.length || editing?.mentionHallIds.length || restored?.mentionUsers.length || restored?.mentionHallIds.length) refreshTargets();
  }, [editing, restored, refreshTargets]);

  function trackMention(text: string, cursor: number) {
    const next = findComposerQuery(text, cursor, boothsEnabled);
    setBoothIndex(-1);
    setBoothLimit(boothChoiceStep);
    setQuery(next);
    if (next?.kind === 'mention') refreshTargets();
  }

  function setTextAt(text: string, cursor: number) {
    setBody(text);
    requestAnimationFrame(() => {
      input.current?.focus({ preventScroll: true });
      input.current?.setSelectionRange(cursor, cursor);
    });
  }

  function addAt() {
    const editor = input.current;
    const start = Math.max(0, Math.min(body.length, editor?.selectionStart ?? body.length));
    const end = Math.max(start, Math.min(body.length, editor?.selectionEnd ?? start));
    // With a booth catalog, a second tap right after a standalone @ upgrades it to @@.
    const { nextText, cursor } = computeAtButtonInsertion(body, start, end, boothsEnabled);
    setTextAt(nextText, cursor);
    trackMention(nextText, cursor);
  }

  function insertBooth(booth: FieldChatBooth) {
    if (query?.kind !== 'booth' || disabled) return;
    const suffix = body.slice(query.end);
    // Comments store the plain booth code so the body stays readable and searchable.
    const inserted = booth.code + (/^[\s，。！？；、,.!?;:]/u.test(suffix) ? '' : ' ');
    const next = body.slice(0, query.start) + inserted + suffix;
    if (next.length > FIELD_TASK_COMMENT_MAX_LENGTH) return;
    setTextAt(next, query.start + inserted.length);
    setQuery(undefined);
    setBoothIndex(-1);
  }
  function insertMention(mention: Mention) {
    if (query?.kind !== 'mention') return;
    const text = `@${mention.label} `;
    setTextAt(body.slice(0, query.start) + text + body.slice(query.end), query.start + text.length);
    setSelected(current => [...current.filter(item => item.id !== mention.id || item.kind !== mention.kind), mention]);
    setQuery(undefined);
    setBoothIndex(-1);
  }

  function chooseFiles(chosen: readonly File[], meta?: UnifiedComposerAttachMeta) {
    if (pending || !chosen.length) return;
    try {
      chosen.forEach(checkFieldChatImageInput);
      if (chosen.length + imageCount > FIELD_TASK_COMMENT_MAX_IMAGES) {
        setError(t('commentMaxImagesError', { max: FIELD_TASK_COMMENT_MAX_IMAGES }));
        return;
      }
      // An explicit 高清原图 pick turns HD on; a plain album pick into an empty draft clears a stale toggle.
      if (meta?.hd === true) setHdImages(true);
      else if (meta?.hd === false && files.length === 0) setHdImages(false);
      setFiles(current => [...current, ...chosen]);
      setError('');
    } catch (cause) { setError(errorText(cause, t('commentInvalidImageError'))); }
  }

  function composeKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Escape' && query) {
      // Closes only the candidate list; the detail sheet stays open.
      event.stopPropagation();
      setQuery(undefined);
      setBoothIndex(-1);
    }
    const imeActive = event.nativeEvent.isComposing || composing.current || event.keyCode === 229;
    if (!imeActive && query && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      const count = query.kind === 'booth' ? boothChoices.length : matching.length;
      if (count > 0) {
        event.preventDefault();
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        if (query.kind === 'booth' && delta === 1 && boothIndex === count - 1 && hasMoreBooths) {
          setBoothLimit(boothLimit + boothChoiceStep);
          setBoothIndex(boothIndex + 1);
          requestAnimationFrame(() => document.getElementById(`${boothListId}-${boothIndex + 1}`)?.scrollIntoView({ block: 'nearest' }));
          return;
        }
        const index = boothIndex < 0 && delta < 0 ? count - 1 : (boothIndex + delta + count) % count;
        setBoothIndex(index);
        document.getElementById(`${boothListId}-${index}`)?.scrollIntoView({ block: 'nearest' });
        return;
      }
    }
    if (event.key !== 'Enter') return;
    allowNewline.current = false;
    if (imeActive) {
      suppressImeEnter.current = performance.now() + 50;
      return;
    }
    if (event.shiftKey) {
      allowNewline.current = true;
      window.setTimeout(() => { allowNewline.current = false; });
      return;
    }
    event.preventDefault();
    if (event.repeat || performance.now() < suppressImeEnter.current) return;
    if (chooseBoothFromKeyboard.current()) {
      suppressImeEnter.current = performance.now() + 120;
      suppressCandidateSubmitUntil.current = performance.now() + 120;
      return;
    }
    suppressImeEnter.current = performance.now() + 120;
    submitRef.current(false);
  }

  function buildAttempt(): { draft: FieldTaskCommentWrite; mentionLabels: string[] } {
    const restoredMention = (item: Mention) => restored && (item.kind === 'all' ? restored.mentionAll :
      (item.kind === 'member' ? restored.mentionUsers : restored.mentionHallIds).includes(item.id));
    const candidates = [...selected, ...options.filter(item => editing && isExistingMention(item, editing) || restoredMention(item))];
    const labels = new Set(findFieldChatMentions(body, [...candidates.map(item => item.label), ...(editing?.mentionLabels ?? [])]).map(match => match.label));
    const active = candidates.filter(item => labels.has(item.label));
    const keepOriginalTargets = editing && (editing.body === body || (editing.mentionLabels.length > 0 &&
      new Set(editing.mentionLabels).size === editing.mentionLabels.length && editing.mentionLabels.every(label => labels.has(label))));
    const keepRestored = restored?.body === body ? restored : undefined;
    return { mentionLabels: [...new Set(active.map(item => item.label))], draft: {
      operationId: operationId(), boothScope: restored ? Boolean(restored.boothScope) : boothScope, comment: editing, body, keptImages, files, hdImages: hdImages || undefined,
      mentionUsers: [...(keepRestored?.mentionUsers ?? []), ...(keepOriginalTargets ? editing.mentionUserIds : []),
        ...active.filter(item => item.kind === 'member').map(item => item.id)],
      mentionAll: active.some(item => item.kind === 'all') || Boolean(keepRestored?.mentionAll || keepOriginalTargets && editing.mentionAll),
      mentionHallIds: [...(keepRestored?.mentionHallIds ?? []), ...(keepOriginalTargets ? editing.mentionHallIds : []),
        ...active.filter(item => item.kind === 'hall').map(item => item.id)],
    } };
  }

  /** `fromSendButton` marks an explicit tap on the send button (UnifiedChatComposer `onSend`). */
  async function submit(fromSendButton: boolean) {
    if (!fromSendButton && performance.now() < suppressCandidateSubmitUntil.current) return;
    if (!lifetime || lifetime.aborted || sendLock.current || (!pending && !body.trim() && !imageCount)) return;
    const attempt = pending ? { draft: pending, mentionLabels: [] } : buildAttempt();
    const draft = attempt.draft;
    if (onSubmitNew && !editing && !draft.files.length) {
      // The draft clears at once; the thread shows the comment as sending and keeps it retryable.
      setBody('');
      setKeptImages([]);
      setFiles([]); setHdImages(false);
      setSelected([]);
      setQuery(undefined);
      setBoothIndex(-1);
      setPending(undefined);
      setError('');
      onSubmitNew(draft, { mentionLabels: attempt.mentionLabels, scope });
      return;
    }
    sendLock.current = true;
    if (draft.files.length) {
      setSending(true);
      setError('');
      try {
        await addCommentImage(scope, draft);
        if (lifetime.aborted) return;
        setBody('');
        setKeptImages([]);
        setFiles([]); setHdImages(false);
        setSelected([]);
        setQuery(undefined);
        if (editing) input.current?.blur();
        onCancel();
      } catch {
        if (!lifetime.aborted) setError(tRef.current('commentSavePendingImgError'));
      } finally {
        sendLock.current = false;
        if (!lifetime.aborted) setSending(false);
      }
      return;
    }
    setPending(draft);
    setSending(true);
    setError('');
    setQuery(undefined);
    try {
      const saved = await withFieldRequestDeadline(lifetime, signal => writeFieldTaskComment(client, scope, draft, signal), 45_000);
      if (lifetime.aborted) return;
      setBody('');
      setKeptImages([]);
      setFiles([]); setHdImages(false);
      setSelected([]);
      setPending(undefined);
      if (editing) input.current?.blur();
      onSaved(saved);
    } catch (cause) {
      if (lifetime.aborted) return;
      if (cause instanceof FieldTaskCommentError) {
        if (cause.denied) onDenied();
        if (cause.rejected) setPending(undefined);
      }
      setError(errorText(cause, tRef.current('commentUnconfirmed')));
    } finally {
      sendLock.current = false;
      if (!lifetime.aborted) setSending(false);
    }
  }

  const search = query?.kind === 'mention' ? query.text.normalize('NFKC').toLowerCase() : undefined;
  const matching = search === undefined ? [] : options.filter(item => item.label.normalize('NFKC').toLowerCase().includes(search) ||
    item.hint?.normalize('NFKC').toLowerCase().includes(search) || (item.kind === 'all' && 'all'.startsWith(search)));
  chooseBoothFromKeyboard.current = () => {
    if (!query || disabled) return false;
    if (query.kind === 'mention') {
      const target = matching[boothIndex];
      if (!target) return false;
      insertMention(target);
      return true;
    }
    const booth = boothChoices[boothIndex] ?? resolveFieldChatBooth(boothLookup, query.text, { eventDay });
    if (!booth) return false;
    insertBooth(booth);
    return true;
  };
  const activeOptionId = query && ((query.kind === 'booth' && boothChoices[boothIndex]) || (query.kind === 'mention' && matching[boothIndex]))
    ? `${boothListId}-${boothIndex}` : undefined;
  const sendLabel = sending ? t('commentSaving') : pending ? t('commentRetrySave') : editing ? t('commentSaveEdit') : t('commentSubmitBtn');
  const canSend = !sending && Boolean(pending || body.trim() || imageCount);
  submitRef.current = fromSendButton => { void submit(fromSendButton); };
  // Kept cloud images (editing) have no local preview, so they show the placeholder tile; staged files preview locally.
  const fileOccurrences = new Map<string, number>();
  const pendingImages: UnifiedComposerPendingImage[] = [
    ...keptImages.map((path, index) => ({
      id: `kept:${path}`, label: t('commentImageLabel', { index: index + 1 }),
      onRemove: () => setKeptImages(current => current.filter(item => item !== path)),
    })),
    ...files.map((file, index) => {
      let key = fileKeys.current.get(file);
      if (!key) { key = operationId(); fileKeys.current.set(file, key); }
      const seen = fileOccurrences.get(key) ?? 0;
      fileOccurrences.set(key, seen + 1);
      return {
        id: seen ? `file:${key}:${seen}` : `file:${key}`, previewUrl: filePreviews.get(file),
        label: file.name || t('commentPendingImageLabel', { index: index + 1 }), hd: hdImages,
        onRemove: () => setFiles(current => current.filter((_, position) => position !== index)),
      };
    }),
  ];
  return <UnifiedChatComposer
    className="field-task-comment-ucc" scene="expressive"
    formRef={formRef} textareaRef={input}
    formDataAttrs={{ 'data-field-sheet-keyboard-first': '', 'data-field-editor-group': '', 'data-field-editor-dock': '', 'data-can-send': canSend || undefined }}
    inputDataAttrs={{ 'data-field-comment': true }}
    value={body}
    onChange={(value, event) => { setBody(value); trackMention(value, event.currentTarget.selectionStart); }}
    onSend={() => submitRef.current(true)}
    placeholder={t('commentPlaceholder')} ariaLabel={editing ? t('commentEditAria') : t('commentContentAria')}
    maxLength={FIELD_TASK_COMMENT_MAX_LENGTH} maxTextareaHeight={124}
    // A pending save keeps its draft frozen until the retry settles: no typing, attaching or removing images.
    disabled={disabled} readOnly={disabled} sending={sending} canSendOverride={canSend}
    sendLabel={sendLabel}
    pendingImages={pendingImages} maxImages={FIELD_TASK_COMMENT_MAX_IMAGES}
    onAttachFiles={chooseFiles} attachMenuActions={commentAttachMenuActions} attachAccept={fieldChatImageInputTypes} attachLabel={t('commentAttachLabel')} attachDisabled={disabled}
    onMentionTrigger={addAt} mentionDisabled={disabled} mentionLabel={t('chatMentionBtn')}
    onCancel={editing && !pending ? () => { input.current?.blur(); setHdImages(false); onCancel(); } : undefined} cancelLabel={t('uccCancelDefault')}
    keepFocusOnActions
    onKeyDown={composeKey}
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={() => { composing.current = false; suppressImeEnter.current = performance.now() + 50; }}
    onBlur={event => {
      // Any real blur (sheet drag keyboard-first, reverse-swipe, or system dismiss) closes the popup cleanly.
      const next = event.relatedTarget;
      if (!(next instanceof Element && next.closest('[data-composer-popup]'))) {
        setQuery(undefined);
        setBoothIndex(-1);
      }
    }}
    onPasteCustom={event => {
      // The shared composer ignores image pastes once every slot is taken; say why instead of dropping them silently.
      if (disabled || imageCount < FIELD_TASK_COMMENT_MAX_IMAGES) return;
      if (!extractClipboardImageFiles(event.clipboardData).length) return;
      event.preventDefault();
      setError(t('commentMaxImagesError', { max: FIELD_TASK_COMMENT_MAX_IMAGES }));
    }}
    inputAriaProps={{
      'aria-autocomplete': 'list', 'aria-controls': query ? boothListId : undefined, 'aria-activedescendant': activeOptionId,
    }}
    trayExtra={files.length > 0
      ? <ImageHdToggle scene="expressive" pressed={hdImages} onPressedChange={setHdImages} disabled={disabled || sending} />
      : undefined}
    popupSlot={<FieldComposerMentionPopup open={Boolean(query && !disabled && !suspended)} mode={query?.kind ?? 'mention'}
      anchorRef={formRef} boothsEnabled={boothsEnabled}
      mentionItems={matching.map(item => ({
        key: `${item.kind}:${item.id}`, label: item.label,
        hint: assignmentEnabled && item.kind === 'member' ? t('commentMentionAssignHint') : item.hint ? t('chatHallWithVenueHint', { venue: item.hint }) : undefined,
        onSelect: () => insertMention(item),
      }))}
      mentionLoading={targetsLoading} mentionError={targetError} onRetryMentions={refreshTargets}
      booths={boothChoices} activeIndex={boothIndex} boothListId={boothListId} onPickBooth={insertBooth}
      hasMoreBooths={hasMoreBooths} onLoadMore={() => setBoothLimit(boothLimit + boothChoiceStep)}
      onRequestClose={() => setQuery(undefined)} />}
    footerSlot={error ? <p className="field-error" role="alert">{error}</p> : undefined}
  />;
}

export default function FieldTaskComments(props: Props) {
  // LiveFieldPage keeps its activity worker mounted while this drawer closes.
  const localJobs = useFieldCommentImages(props.client, props, props.imageJobs === undefined);
  return <TaskComments {...props} imageJobs={props.imageJobs ?? localJobs} />;
}

function TaskComments(props: Props & { imageJobs: readonly CommentImageJob[] }) {
  const tasksKey = JSON.stringify([...new Set([props.taskId, ...(props.taskIds ?? [])])].sort());
  return <CommentThread key={JSON.stringify([props.teamId, props.eventId, props.userId, props.taskId, tasksKey])} {...props} tasksKey={tasksKey} />;
}

function CommentThread({ assignmentEnabled = true, client, teamId, eventId, taskId, tasksKey, taskIds, userId, canWrite = true, focusCommentId,
  focusTaskId, autoFocusComposer, imageJobs, focusImageFailure, onDirtyChange, booths, onSearchBooths, eventDay, preferredBoothMapId,
}: Props & { tasksKey: string; imageJobs: readonly CommentImageJob[] }) {
  const { locale, t } = useFieldDeepMessages();
  const tRef = useRef(t);
  tRef.current = t;
  const scope = useMemo(() => ({ teamId, eventId, taskId, userId }), [teamId, eventId, taskId, userId]);
  const group = Boolean(taskIds);
  const readPage = group ? loadFieldBoothComments : loadFieldTaskComments;
  const scopes = useMemo(() => new Map((JSON.parse(tasksKey) as string[]).map(id => [id, { ...scope, taskId: id }])), [scope, tasksKey]);
  const loadAttachment = useCallback((path: string, signal: AbortSignal) => {
    const original = scopes.get(path.split('/')[3]);
    if (!original) return Promise.reject(new FieldTaskCommentError(tRef.current('commentVerifyImageError')));
    return downloadFieldTaskCommentImage(client, original, path, signal);
  }, [client, scopes]);
  const headingId = useId();
  const messageNow = useFieldMessageJstNow();
  const [comments, setComments] = useState<FieldTaskComment[]>([]);
  const latestComments = useRef(comments);
  latestComments.current = comments;
  const commentIds = useMemo(() => new Set(comments.map(comment => comment.id)), [comments]);
  const [editing, setEditing] = useState<FieldTaskComment>();
  const editingRef = useRef(editing);
  editingRef.current = editing;
  // Without write access the new composer is not rendered, so a refused draft must stay on its row.
  const canWriteRef = useRef(canWrite);
  canWriteRef.current = canWrite;
  // New text comments render at once as optimistic rows and are written in submission order.
  // The saved comment reuses the operation id, so any read that returns it confirms the row.
  // Unresolved rows from an earlier opening of this task set come back from the module store.
  const optimisticStoreKey = JSON.stringify([teamId, eventId, userId, tasksKey]);
  const [optimisticStore] = useState<OptimisticCommentStore>(() => {
    const stored = commentOptimisticStores.get(optimisticStoreKey);
    return stored ? { entries: settleUnconfirmedComments(stored.entries), payloads: stored.payloads } : { entries: [], payloads: new Map() };
  });
  const [optimisticEntries, setOptimisticEntries] = useState<OptimisticSendEntry[]>(optimisticStore.entries);
  const latestOptimistic = useRef(optimisticEntries);
  latestOptimistic.current = optimisticEntries;
  const optimisticPayloads = useRef(optimisticStore.payloads);
  const optimisticInFlight = useRef(new Set<string>());
  const sendQueue = useRef<Promise<void>>(Promise.resolve());
  // A read that confirms an in-flight write releases the serialized queue at once instead of
  // leaving it blocked on a stalled HTTP response until the write deadline.
  const confirmWaiters = useRef(new Map<string, () => void>());
  const [sendError, setSendError] = useState('');
  // Rows that rise once on arrival; ids leave the set after the animation so it never replays.
  const [enteringIds, setEnteringIds] = useState<ReadonlySet<string>>(noIds);
  const enterTimers = useRef(new Set<number>());
  const loaded = useRef(false);
  const [newDirty, setNewDirty] = useState(false);
  const [editDirty, setEditDirty] = useState(false);
  // Only the new composer's own text and images: a refused draft is handed back only when this is clear.
  const newComposerDirty = useRef(false);
  const trackNewDirty = useCallback((value: boolean) => {
    newComposerDirty.current = value;
    setNewDirty(value);
  }, []);
  const [status, setStatus] = useState<'loading' | 'ready' | 'offline' | 'denied'>('loading');
  // A comment confirmed by a read renders from `comments` in the same commit, before the reconcile effect runs.
  const pendingComments: OptimisticSendEntry[] = status === 'denied' ? [] : optimisticEntries.filter(entry => !commentIds.has(entry.operationId));
  // Sending, queued and failed comments are unsaved work, so the sheet's close guard covers them too.
  const hasUnresolvedOptimistic = status !== 'denied' && pendingComments.length > 0;
  const dirty = newDirty || editDirty || hasUnresolvedOptimistic;
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    // Payloads share one Map with the store, so only the entry list needs copying back.
    if (optimisticEntries.length) commentOptimisticStores.set(optimisticStoreKey, { entries: optimisticEntries, payloads: optimisticPayloads.current });
    else commentOptimisticStores.delete(optimisticStoreKey);
  }, [optimisticStoreKey, optimisticEntries]);
  useEffect(() => () => {
    // Closing aborts the thread lifetime, which cuts off in-flight and queued writes. Their outcome is unknown,
    // so they return as failed rows for the same-operation retry; a read on reopen clears any that landed.
    const stored = commentOptimisticStores.get(optimisticStoreKey);
    if (stored) stored.entries = settleUnconfirmedComments(stored.entries);
  }, [optimisticStoreKey]);
  const sectionRef = useRef<HTMLElement>(null);
  // Either the new-comment or the editing composer may own the keyboard.
  const focusedCommentInput = useCallback(() => {
    const active = document.activeElement;
    return active instanceof HTMLTextAreaElement && active.hasAttribute('data-field-comment') &&
      sectionRef.current?.contains(active) ? active : null;
  }, []);
  const focusedCommentComposer = useCallback(() => focusedCommentInput()?.closest('form') ?? null, [focusedCommentInput]);
  const [dismissSignal, setDismissSignal] = useState(0);
  useReverseSwipeDismissKeyboard({
    containerRef: sectionRef, composerRef: focusedCommentComposer, inputRef: focusedCommentInput,
    enabled: canWrite && status !== 'denied',
    onDismiss: () => setDismissSignal(count => count + 1),
  });
  const [error, setError] = useState('');
  const [hasOlder, setHasOlder] = useState(false);
  const [readingOlder, setReadingOlder] = useState(false);
  const [controller, setController] = useState<AbortController>();
  const oldest = useRef<FieldTaskComment | undefined>(undefined);
  const hasLoadedOlder = useRef(false);
  const refresh = useRef<() => void>(() => {});
  const focused = useRef<string | undefined>(undefined);

  function holdEntering(ids: readonly string[]) {
    if (!ids.length) return;
    setEnteringIds(current => {
      const next = new Set(current);
      for (const id of ids) next.add(id);
      return next;
    });
    const timer = window.setTimeout(() => {
      enterTimers.current.delete(timer);
      setEnteringIds(current => {
        if (!ids.some(id => current.has(id))) return current;
        const next = new Set(current);
        for (const id of ids) next.delete(id);
        return next;
      });
    }, enterHoldMs);
    enterTimers.current.add(timer);
  }

  useEffect(() => {
    const timers = enterTimers.current;
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  // `arriving` marks live deliveries after the first read. Older pages and focused lookups never rise,
  // and a comment already on screen as an optimistic row keeps its node instead of rising again.
  function merge(incoming: readonly FieldTaskComment[], arriving = false) {
    if (!incoming.length) return;
    if (arriving && loaded.current) {
      const known = new Set(latestComments.current.map(comment => comment.id));
      for (const entry of latestOptimistic.current) known.add(entry.operationId);
      // Pages arrive newest first; sort so a backlog animates only its newest few.
      holdEntering(incoming.filter(comment => scopes.has(comment.taskId) && !known.has(comment.id))
        .sort(byTime).slice(-enterBurstLimit).map(comment => comment.id));
    }
    setComments(previous => {
      const rows = new Map(previous.map(item => [item.id, item]));
      for (const item of incoming) {
        if (!scopes.has(item.taskId)) continue;
        const former = rows.get(item.id);
        if (!former || BigInt(item.version) >= BigInt(former.version)) rows.set(item.id, item);
      }
      return [...rows.values()].sort(byTime);
    });
    releaseConfirmedComments(incoming.filter(comment => scopes.has(comment.taskId)).map(comment => comment.id));
  }

  function releaseConfirmedComments(ids: Iterable<string>) {
    const waiters = confirmWaiters.current;
    if (!waiters.size) return;
    for (const id of ids) {
      const confirm = waiters.get(id);
      if (!confirm) continue;
      waiters.delete(id);
      confirm();
    }
  }

  const deny = useCallback(() => {
    setStatus('denied');
    setComments([]);
    setHasOlder(false);
    setEditing(undefined);
    setError(tRef.current('commentNoAccessError'));
    // A task set this account can no longer read keeps no pending comments, here or in the store.
    optimisticPayloads.current.clear();
    setOptimisticEntries([]);
    commentOptimisticStores.delete(optimisticStoreKey);
  }, [optimisticStoreKey]);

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
        const rows = await withFieldRequestDeadline(lifetime.signal, signal => readPage(client, scope, undefined, signal));
        if (lifetime.signal.aborted) return;
        merge(rows, true);
        loaded.current = true;
        if (!hasLoadedOlder.current) {
          oldest.current = rows.at(-1);
          setHasOlder(rows.length === FIELD_TASK_COMMENT_PAGE_SIZE);
        }
        setStatus('ready');
        setError('');
      } catch (cause) {
        if (lifetime.signal.aborted) return;
        if (cause instanceof FieldTaskCommentError && cause.denied) deny();
        else { setStatus('offline'); setError(errorText(cause, tRef.current('commentLoadError'))); }
      } finally {
        fetching = false;
        if (again) { again = false; void read(); }
      }
    }
    refresh.current = () => { void read(); };
    const channel = client.channel(`task-comments:${scope.taskId}:${scope.userId}:${operationId()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'field_task_comments', filter: group ? `event_id=eq.${scope.eventId}` : `task_id=eq.${scope.taskId}` }, payload => {
        const original = 'task_id' in payload.new && typeof payload.new.task_id === 'string' ? scopes.get(payload.new.task_id) : group ? undefined : scope;
        if (!original) return;
        const id = 'id' in payload.new ? payload.new.id : undefined;
        if (typeof id !== 'string') { void read(); return; }
        void withFieldRequestDeadline(lifetime.signal, signal => loadFieldTaskComment(client, original, id, signal))
          .then(row => {
            if (lifetime.signal.aborted || !row) return;
            merge([row], true);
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
  }, [client, scope, scopes, group, readPage, deny]);

  const hasFocusedComment = comments.some(comment => comment.id === focusCommentId);
  useEffect(() => {
    if (!focusCommentId || !controller || hasFocusedComment || status === 'denied') return;
    const original = scopes.get(focusTaskId ?? taskId);
    if (!original) return;
    const lifetime = new AbortController();
    const cancel = () => lifetime.abort();
    controller.signal.addEventListener('abort', cancel, { once: true });
    void withFieldRequestDeadline(lifetime.signal, signal => loadFieldTaskComment(client, original, focusCommentId, signal))
      .then(row => { if (row && !lifetime.signal.aborted) merge([row]); })
      .catch(cause => {
        if (cause instanceof FieldTaskCommentError && cause.denied && !lifetime.signal.aborted) deny();
      });
    return () => { controller.signal.removeEventListener('abort', cancel); cancel(); };
  }, [client, scopes, taskId, focusTaskId, controller, focusCommentId, hasFocusedComment, status, deny]);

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
      const rows = await withFieldRequestDeadline(controller.signal, signal => readPage(client, scope, cursor, signal));
      if (controller.signal.aborted) return;
      hasLoadedOlder.current = true;
      oldest.current = rows.at(-1) ?? oldest.current;
      setHasOlder(rows.length === FIELD_TASK_COMMENT_PAGE_SIZE);
      setError('');
      merge(rows);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof FieldTaskCommentError && cause.denied) deny();
      else setError(errorText(cause, tRef.current('commentLoadOlderError')));
    } finally { if (!controller.signal.aborted) setReadingOlder(false); }
  }

  const [restored, setRestored] = useState<{ id: string; taskId: string; draft: FieldTaskCommentWrite }>();
  const restoredNew = restored && !restored.draft.comment ? restored : undefined;
  const [outboxError, setOutboxError] = useState('');
  const matchingJobs = imageJobs.filter(job => scopes.has(job.target.taskId));
  const firstFailure = matchingJobs.find(job => job.failure)?.id;
  const failureTarget = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusImageFailure || !firstFailure) return;
    failureTarget.current?.scrollIntoView({ block: 'nearest' });
    failureTarget.current?.focus({ preventScroll: true });
  }, [focusImageFailure, firstFailure]);

  useEffect(() => subscribeFieldTaskCommentSaves(scope, comment => {
    if (scopes.has(comment.taskId)) merge([comment], true);
  }), [scope, scopes]);

  useEffect(() => {
    // Any read that returns the operation id confirms the optimistic row, including one
    // that already failed locally after its response was lost.
    if (!commentIds.size) return;
    releaseConfirmedComments(commentIds);
    for (const id of optimisticPayloads.current.keys()) {
      if (commentIds.has(id)) optimisticPayloads.current.delete(id);
    }
    setOptimisticEntries(current => {
      if (!current.length) return current;
      const next = reconcileOptimisticSendEntries(current, commentIds);
      return next.length === current.length ? current : next;
    });
  }, [commentIds]);

  const lifetimeSignal = useRef<AbortSignal>(undefined);
  lifetimeSignal.current = controller?.signal;

  function startOptimisticComment(draft: FieldTaskCommentWrite, meta: NewCommentMeta) {
    const id = draft.operationId;
    if (optimisticPayloads.current.has(id)) return;
    optimisticPayloads.current.set(id, { ...meta, draft });
    const entry = createOptimisticSendEntry({
      operationId: id, roomOrTaskKey: meta.scope.taskId, body: draft.body,
      createdAt: new Date().toISOString(), imageCount: draft.keptImages.length + draft.files.length,
    });
    setOptimisticEntries(current => [...current.filter(item => item.operationId !== id), entry]);
    holdEntering([id]);
    setSendError('');
    // A retrieved new-comment draft has now been sent; the composer returns to a blank draft.
    setRestored(current => current && !current.draft.comment ? undefined : current);
    dispatchOptimisticComment(id);
  }

  function dispatchOptimisticComment(id: string) {
    if (optimisticInFlight.current.has(id)) return;
    optimisticInFlight.current.add(id);
    // One write at a time keeps saved order equal to submission order.
    sendQueue.current = sendQueue.current.then(() => deliverOptimisticComment(id)).catch(() => {});
  }

  async function deliverOptimisticComment(id: string) {
    const payload = optimisticPayloads.current.get(id);
    const lifetime = lifetimeSignal.current;
    // Per-operation request: closing the thread aborts it through the lifetime, and a read that confirms
    // the operation aborts it too, so a stalled response never holds the queue to the deadline.
    const request = new AbortController();
    const cancel = () => request.abort(lifetime?.reason);
    let confirmedBySync = false;
    try {
      if (!payload) {
        // Confirmed or discarded while it waited in the queue.
        setOptimisticEntries(entries => entries.filter(entry => entry.operationId !== id));
        return;
      }
      if (latestComments.current.some(comment => comment.id === id)) {
        // A read confirmed it while it waited in the queue.
        optimisticPayloads.current.delete(id);
        setOptimisticEntries(entries => reconcileOptimisticSendEntries(entries, new Set([id])));
        return;
      }
      if (!lifetime || lifetime.aborted) throw new Error(tRef.current('commentUnconfirmed'));
      lifetime.addEventListener('abort', cancel, { once: true });
      confirmWaiters.current.set(id, () => { confirmedBySync = true; request.abort(); });
      // The deadline helper races the write against `request.signal`, so a confirmation settles this await at once.
      const saved = await withFieldRequestDeadline(request.signal,
        signal => writeFieldTaskComment(client, payload.scope, payload.draft, signal), commentDeadlineMs);
      confirmWaiters.current.delete(id);
      merge([saved], true);
      optimisticPayloads.current.delete(id);
      setOptimisticEntries(entries => reconcileOptimisticSendEntries(entries, new Set([id, saved.id])));
    } catch (cause) {
      // Confirmed by a read (or access was denied) while the write was open: the late abort or error is moot.
      if (confirmedBySync || !optimisticPayloads.current.has(id) || latestComments.current.some(comment => comment.id === id)) return;
      const aborted = !lifetime || lifetime.aborted;
      if (!aborted && cause instanceof FieldTaskCommentError && cause.denied) {
        deny();
      } else if (!aborted && cause instanceof FieldTaskCommentError && cause.rejected) {
        // The server refused this payload; replaying the same operation cannot succeed.
        const reason = cause.message;
        // Hand the draft back for editing unless that would replace newer typing or an open edit.
        if (payload && canWriteRef.current && !editingRef.current && !newComposerDirty.current) {
          optimisticPayloads.current.delete(id);
          setOptimisticEntries(entries => entries.filter(entry => entry.operationId !== id));
          // The composer builds a fresh operation id for the edited resend.
          setRestored({ id: `rejected:${id}`, taskId: payload.scope.taskId, draft: payload.draft });
          setSendError(reason);
        } else {
          // Keep the refused draft as a failed row the user can restore once the composer is free.
          if (payload) payload.rejected = true;
          setOptimisticEntries(entries => markOptimisticSendFailed(entries, id, reason));
        }
      } else {
        setOptimisticEntries(entries => markOptimisticSendFailed(entries, id,
          !aborted && cause instanceof Error && cause.message ? cause.message : tRef.current('commentUnconfirmed')));
      }
    } finally {
      confirmWaiters.current.delete(id);
      lifetime?.removeEventListener('abort', cancel);
      optimisticInFlight.current.delete(id);
    }
  }

  function retryOptimisticComment(id: string) {
    const payload = optimisticPayloads.current.get(id);
    // A refused draft fails the same way again; it can only be restored and edited.
    if (optimisticInFlight.current.has(id) || !payload || payload.rejected) return;
    setOptimisticEntries(entries => markOptimisticSendRetrying(entries, id));
    setSendError('');
    dispatchOptimisticComment(id);
  }

  function restoreRejectedComment(id: string) {
    const payload = optimisticPayloads.current.get(id);
    if (optimisticInFlight.current.has(id) || !payload?.rejected || !canWriteRef.current || editingRef.current || newComposerDirty.current) return;
    const reason = latestOptimistic.current.find(entry => entry.operationId === id)?.errorMessage;
    // Restore first; the row and payload leave only once the draft is back in the composer.
    setRestored({ id: `rejected:${id}`, taskId: payload.scope.taskId, draft: payload.draft });
    optimisticPayloads.current.delete(id);
    setOptimisticEntries(entries => entries.filter(entry => entry.operationId !== id));
    setSendError(reason ?? '');
  }

  function discardOptimisticComment(id: string) {
    if (optimisticInFlight.current.has(id)) return;
    optimisticPayloads.current.delete(id);
    setOptimisticEntries(entries => entries.filter(entry => entry.operationId !== id));
  }

  async function retrieve(job: CommentImageJob) {
    const original = job.draft.comment && comments.find(comment => comment.id === job.draft.comment?.id);
    if (job.draft.comment && !original) return;
    try {
      if (!await retrieveCommentImage(job)) return;
      setEditing(original);
      setRestored({ id: job.id, taskId: job.target.taskId, draft: job.draft });
      setOutboxError('');
    } catch { setOutboxError(tRef.current('commentRetrieveImgError')); }
  }

  function saved(comment: FieldTaskComment) {
    setEditing(current => current?.id === comment.id ? undefined : current);
  }

  const retryLabel = locale === 'zh-CN' ? '重试' : t('chatRetryBtn');
  let ownName = t('chatOwnSelfName');
  for (let index = comments.length - 1; index >= 0; index--) {
    if (comments[index].authorId === userId) { ownName = comments[index].authorName; break; }
  }
  const commentRows = comments.map((comment, index) => {
    const own = comment.authorId === userId;
    const continuation = index > 0 && comments[index - 1].authorId === comment.authorId;
    // Trailing optimistic comments continue the own group, so the avatar moves to the newest of them.
    const showAvatar = endsAuthorGroup(comments, index) && !(pendingComments.length > 0 && own && index === comments.length - 1);
    const isEditing = editing?.id === comment.id;
    const entering = enteringIds.has(comment.id);
    const timeLabel = formatFieldMessageTime(comment.createdAt, messageNow);
    const editedTimeLabel = comment.editedAt ? formatFieldMessageTime(comment.editedAt, messageNow) : '';
    return <article key={comment.id} tabIndex={-1} id={`field-comment-${headingId}-${comment.id}`}
      className={`field-chat-message field-task-comment${own ? ' own' : ''}${entering ? ' field-task-comment--enter' : ''}`}
      data-enter={entering || undefined}
      data-chat-highlighted={focusCommentId === comment.id || undefined}
      data-comment-editing={isEditing || undefined} data-continuation={continuation || undefined}>
      {showAvatar ? <FieldChatAvatar authorName={comment.authorName} /> : <span className="field-chat-avatar-space" aria-hidden="true" />}
      <FieldMessageBubble author={comment.authorName} dateTime={comment.createdAt} timeLabel={timeLabel}
        metadata={<>
          {comment.editedAt && <small title={editedTimeLabel ? t('commentEditedAtTitle', { time: editedTimeLabel }) : t('commentEditedBadge')}>{t('commentEditedBadge')}</small>}
          {canWrite && own && !editing && !matchingJobs.some(job => job.draft.comment?.id === comment.id) && <button className="field-icon-button field-task-comment-edit" type="button"
            aria-label={t('commentEditBtnAria')} onClick={() => { setRestored(undefined); setEditing(comment); }}><Pencil size={15} aria-hidden="true" /></button>}
        </>}>
        {isEditing ? <CommentComposer assignmentEnabled={assignmentEnabled} key={restored?.id ?? comment.id} client={client} scope={scopes.get(comment.taskId)!} boothScope={group} editing={comment}
          dismissSignal={dismissSignal} booths={booths} onSearchBooths={onSearchBooths} eventDay={eventDay} preferredBoothMapId={preferredBoothMapId}
          onDirtyChange={onDirtyChange && setEditDirty}
          restored={restored?.draft.comment?.id === comment.id ? restored.draft : undefined}
          lifetime={controller?.signal} autoFocus onCancel={() => { setRestored(undefined); setEditing(undefined); }} onSaved={saved} onDenied={deny} /> : <>
          {comment.mentionLabels.length > 0 && <div className="field-chat-tags">
            {comment.mentionLabels.map((label, i) => <span key={`${label}:${i}`}>@{label}</span>)}</div>}
          {comment.body && <p>{comment.body}</p>}
          {comment.images.length > 0 && <FieldAttachmentGallery paths={comment.images} label={t('commentGalleryLabel')} loadImage={loadAttachment} />}
        </>}
      </FieldMessageBubble>
    </article>;
  });
  // Plain <article> rows with the same key as the saved comment (operation id === saved id), so the saved
  // comment takes over this node and its bubble eases from muted to confirmed in place.
  const lastComment = comments.at(-1);
  // A refused draft returns to the composer only when that cannot replace newer typing or an open edit.
  const restoreBlocked = !canWrite || Boolean(editing) || newDirty;
  const restoreHint = editing ? t('commentRestoreEditHint') : t('chatRestoreBlockedHint');
  const optimisticCommentRows = pendingComments.map((entry, index) => {
    const payload = optimisticPayloads.current.get(entry.operationId);
    const continuation = index > 0 || lastComment?.authorId === userId;
    const entering = enteringIds.has(entry.operationId);
    const failed = entry.status === 'failed';
    // Third child of a row-reverse own row, so the send status sits just left of the bubble.
    return <article key={entry.operationId} tabIndex={-1} id={`field-comment-${headingId}-${entry.operationId}`}
      className={`field-chat-message field-task-comment own${entering ? ' field-task-comment--enter' : ''}`}
      data-enter={entering || undefined} data-send-state={entry.status} data-continuation={continuation || undefined}>
      {index === pendingComments.length - 1
        ? <FieldChatAvatar authorName={ownName} />
        : <span className="field-chat-avatar-space" aria-hidden="true" />}
      <FieldMessageBubble author={ownName} dateTime={entry.createdAt} timeLabel={formatFieldMessageTime(entry.createdAt, messageNow)}>
        {payload && payload.mentionLabels.length > 0 && <div className="field-chat-tags">
          {payload.mentionLabels.map((label, i) => <span key={`${label}:${i}`}>@{label}</span>)}</div>}
        {entry.body && <p>{entry.body}</p>}
        {failed && <div className="field-chat-send-failure">
          <span role="alert">{entry.errorMessage || t('commentUnconfirmed')}</span>
          <span className="field-chat-send-actions">
            {payload?.rejected
              // A refused draft cannot be replayed; it goes back to the composer for editing instead.
              ? <button type="button" className="field-chat-send-retry" disabled={restoreBlocked}
                title={restoreBlocked ? restoreHint : t('chatRestoreToComposerTitle')}
                onClick={() => restoreRejectedComment(entry.operationId)}>{t('chatRestoreBtn')}</button>
              : <button type="button" className="field-chat-send-retry" onClick={() => retryOptimisticComment(entry.operationId)}>
                <RefreshCw size={13} aria-hidden="true" />{retryLabel}</button>}
            <button type="button" className="field-chat-send-dismiss" onClick={() => discardOptimisticComment(entry.operationId)}>{t('commentRemoveBtn')}</button>
          </span>
          {payload?.rejected && restoreBlocked && canWrite && <small className="field-chat-send-hint">{restoreHint}</small>}
        </div>}
      </FieldMessageBubble>
      <span className="field-chat-send-status" data-send-state={entry.status}>
        {failed ? <TriangleAlert size={15} aria-hidden="true" /> : <span className="field-chat-send-spinner" aria-hidden="true" />}
        <span className="field-chat-sr-only">{failed ? t('commentSaveFailedSr') : t('commentSavingSr')}</span>
      </span>
    </article>;
  });

  return <section ref={sectionRef} className="field-task-comments" data-field-park-nav="" aria-labelledby={headingId}>
    <h3 id={headingId}><MessageCircle size={17} />{t('commentSectionTitle')}</h3>
    {hasOlder && <button className="text-button field-task-comments-older" type="button" disabled={readingOlder}
      onClick={() => void readOlder()}>{readingOlder ? t('commentReading') : t('commentReadOlderBtn')}</button>}
    {error && <div className="field-task-comments-notice" role="status"><span>{error}</span>
      {status !== 'denied' && <button className="text-button" type="button" onClick={() => refresh.current()}>{retryLabel}</button>}</div>}
    {outboxError && <p className="field-error" role="alert">{outboxError}</p>}
    {status !== 'denied' && matchingJobs.map(job => <div className="field-task-comments-notice" key={job.id}
      role={job.failure ? 'alert' : 'status'} ref={job.id === firstFailure ? failureTarget : undefined}
      tabIndex={job.id === firstFailure ? -1 : undefined}>
      <span>{job.failure ?? t('commentImgBgSending')}</span>
      {job.failure && <>
        <button className="text-button" type="button" onClick={() => { void retryCommentImage(job).catch(() => setOutboxError(t('commentImgRetryError'))); }}>{retryLabel}</button>
        {job.editable && canWrite && <button className="text-button" type="button" onClick={() => void retrieve(job)}>{t('commentRetrieveInputBtn')}</button>}
      </>}
    </div>)}
    {status === 'loading' && !comments.length && !optimisticEntries.length && <p className="field-task-comments-empty" role="status">{t('commentLoadingEmpty')}</p>}
    {status === 'ready' && !comments.length && !optimisticEntries.length && <p className="field-task-comments-empty">{t('commentEmpty')}</p>}
    {status !== 'denied' && <div className="field-task-comment-list">
      {pendingComments.length ? [...commentRows, ...optimisticCommentRows] : commentRows}
    </div>}
    {sendError && <p className="field-error field-task-comment-send-error" role="alert">{sendError}</p>}
    {canWrite && status !== 'denied' && <div hidden={Boolean(editing)}>
      <CommentComposer assignmentEnabled={assignmentEnabled} key={restoredNew?.id ?? 'new'} client={client} suspended={Boolean(editing)} dismissSignal={dismissSignal}
        booths={booths} onSearchBooths={onSearchBooths} eventDay={eventDay} preferredBoothMapId={preferredBoothMapId}
        onDirtyChange={trackNewDirty} onSubmitNew={startOptimisticComment}
        scope={restoredNew ? scopes.get(restoredNew.taskId)! : scope} boothScope={group} restored={restoredNew?.draft} lifetime={controller?.signal}
        autoFocus={autoFocusComposer || Boolean(restoredNew)} onCancel={() => setRestored(undefined)} onSaved={comment => { saved(comment); setRestored(undefined); }} onDenied={deny} />
    </div>}
  </section>;
}

