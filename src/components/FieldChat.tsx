import { useFieldBoothHyphenation } from './useFieldBoothHyphenation.ts';
import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { ImageHdToggle } from './ImageHdToggle.tsx';
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ChevronDown, ImagePlus, Link2, MapPin, RefreshCw, TriangleAlert, X } from 'lucide-react';
import {
  Menu, MenuCheckboxItem, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger,
} from '../ui/Menu.tsx';
import { useFieldChatImageOutbox, type ChatImageOutbox } from './useFieldChatImageOutbox.ts';
import type { ChatImageJob } from '../lib/field-chat-image-outbox.ts';
import { cloudConfig } from '../lib/supabase.ts';
import { operationId } from '../lib/id.ts';
import { endsAuthorGroup, fieldChatAtEnd, fieldChatAuthorGroupKey, mergeFieldChatMessages } from '../lib/field-chat-scroll.ts';
import {
  createFieldChatBoothIndex, editFieldChatBoothPicks, extractUnresolvedFieldChatBoothRefs, fieldChatBoothKey, fieldChatBoothPlainText,
  filterFieldChatBooths, normalizeFieldChatBoothCode, rebaseFieldChatBoothPicks, resolveFieldChatBooth,
  serializeFieldChatBoothBody, serializeFieldChatBoothReference, splitFieldChatBoothText, type FieldChatBooth, type FieldChatBoothPick, type FieldChatBoothToken,
} from '../lib/field-chat-booths.ts';
import type { FieldGesture } from '../lib/field-preferences.ts';
import { findFieldChatMentions, fieldChatHallContent } from '../lib/field-chat-hall-mentions.ts';
import { fieldMarkLabel, type FieldMarkTarget } from '../lib/field-marks.ts';
import {
  checkFieldChatImageInput, createFieldChatVenueRoom, downloadFieldChatImage, FieldChatError, fieldChatImageInputTypes, isFieldChatFileDrag,
  loadFieldChat, loadFieldChatMainGrants, loadFieldChatRoomHalls, loadFieldChatRoomMembers, loadFieldChatRooms,
  readFieldChatDroppedImages, sendFieldChatMessage, setFieldChatMainGrant,
  type FieldChatHall, type FieldChatMainGrant, type FieldChatMember, type FieldChatMessage, type FieldChatReferenceKind,
  type FieldChatRoom, type FieldChatScope, type FieldChatSend,
} from '../lib/field-chat.ts';
import {
  createFieldChatAutoFollowState,
  reconcileAutoFollowChatRoom,
  recordManualChatRoomSelect,
  resolveAutoFollowChatRoom,
  type FieldChatMapContext,
} from '../lib/field-chat-auto-follow.ts';
import FieldAttachmentGallery from './FieldAttachmentGallery.tsx';
import FieldNavDialog from './FieldNavDialog.tsx';
import FieldChatRoomEditor, { FieldChatVenueRoomForm } from './FieldChatRoomEditor.tsx';
import FieldChatRoomPresence from './FieldChatRoomPresence.tsx';
import FieldMessageBubble, { useFieldMessageJstNow } from './FieldMessageBubble.tsx';
import { formatFieldMessageTime } from '../lib/field-message-time.ts';
import FieldChatAvatar, { useFieldChatAvatarUrls } from './FieldChatAvatar.tsx';
import MemberProfileCardDialog, { type MemberProfileCardTarget } from './MemberProfileCardDialog.tsx';
import { useFieldListPull } from './useFieldListPull.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import { useReverseSwipeDismissKeyboard } from './useFieldComposerMotion.ts';
import FieldComposerMentionPopup from './FieldComposerMentionPopup.tsx';
import {
  extractClipboardImageFiles,
  UnifiedChatComposer,
  type UnifiedComposerAttachCommand,
  type UnifiedComposerAttachMeta,
  type UnifiedComposerPendingImage,
} from './chat-composer/index.ts';
import { computeAtButtonInsertion, findComposerQuery } from '../lib/field-composer-motion.ts';
import { appendChatMentionToEnd } from '../lib/field-chat-mention-append.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import {
  createOptimisticSendEntry, markOptimisticSendFailed, markOptimisticSendRetrying, reconcileOptimisticSendEntries,
  type OptimisticSendEntry,
} from '../lib/field-chat-send-state.ts';
import { getLocale } from '../i18n/index.ts';
import { getFieldDeepTranslator, useFieldDeepMessages, type FieldDeepTranslator } from '../i18n/field-deep.ts';
import { fieldDeepChatBoothStatusLabels } from '../i18n/field-deep-helpers.ts';
import './field-chat.css';

const FieldChatRoomManagerModal = lazy(() => import('./FieldChatRoomManagerModal.tsx'));

function isCrossDayChatRoom(room: FieldChatRoom): boolean {
  return room.kind === 'main' || (room.kind === 'custom' && room.eventDay === null);
}

function formatChatRoomMenuMeta(room: FieldChatRoom, t: FieldDeepTranslator): string | null {
  if (room.kind === 'main') return t('chatRoomMetaMain');
  if (room.kind === 'day') return room.eventDay ? t('chatRoomMetaDayWithDate', { date: room.eventDay }) : t('chatRoomMetaDay');
  if (room.kind === 'venue') return room.eventDay ? t('chatRoomMetaVenueWithDate', { date: room.eventDay }) : t('chatRoomMetaVenue');
  const parts: string[] = [];
  if (room.hallName && room.hallName !== room.label) parts.push(room.hallName);
  parts.push(room.eventDay ? room.eventDay : t('chatRoomMetaEventWide'));
  return parts.join(' · ');
}

type SharedTask = { id: string; label: string; referenceKind?: FieldChatReferenceKind; eventDay?: string | null };
type Mention = { kind: 'user' | 'hall' | 'all'; id: string; label: string; venueName?: string };
export type FieldChatSharedDraft = {
  body: string;
  kind?: FieldChatMessage['kind'];
  mark?: FieldMarkTarget;
  boothPick?: FieldChatBoothPick;
  mention?: Mention;
  caret?: number;
};
type MarkHall = { id: string; name: string; venueName?: string; mapId: string; eventDay: string | null };
type ChatComposer = { text: string; picks: readonly FieldChatBoothPick[] };
type ChatQuery = { kind: 'mention' | 'booth'; start: number; end: number; text: string };
export type FieldChatMessageTarget = { roomId: string; id: string; sequence: string };
type PendingChatSend = { input: FieldChatSend; source: 'composer' | 'drop' };
type ChatDraftSnapshot = { composer: ChatComposer; selected: Mention[]; kind: FieldChatMessage['kind']; task: SharedTask | null; mark?: FieldMarkTarget };
/** What a text send looks like before the server row exists, plus the draft to hand back if the server rejects it. */
type OptimisticChatDisplay = {
  kind: FieldChatMessage['kind'];
  taskLabel?: string;
  boothMark?: FieldMarkTarget;
  mentionLabels: readonly string[];
  draft?: ChatDraftSnapshot;
};
/** `rejected` marks a payload the server refused: replaying it cannot succeed, so the row offers 恢复 instead of 重试. */
type OptimisticChatPayload = OptimisticChatDisplay & { attempt: PendingChatSend; rejected?: boolean };
type OptimisticChatStore = { entries: OptimisticSendEntry[]; payloads: Map<string, OptimisticChatPayload> };
export type FieldChatImageFailure = { count: number; roomId: string; operationId: string; eventDay?: string | null };
export type FieldChatProps = FieldChatScope & {
  mapBoothHyphenated?: boolean;
  onImageFailureChange?: (failure: FieldChatImageFailure | null) => void;
  client: SupabaseClient;
  eventDay: string | null | undefined;
  activeHallId?: string | null;
  autoFollowMapChatRoom?: boolean;
  onAutoFollowMapChatRoomChange?: (enabled: boolean) => void;
  roomControlsTarget: HTMLElement | null;
  roomMembersTarget?: HTMLElement | null;
  requestedRoomId?: string;
  onRequestedRoomConsumed?: () => void;
  requestedMessage?: FieldChatMessageTarget;
  onRequestedMessageConsumed?: () => void;
  sharedTask?: SharedTask | null;
  onSharedTaskConsumed?: () => void;
  sharedDraft?: FieldChatSharedDraft | null;
  onSharedDraftConsumed?: () => void;
  onMarkOpen?: (target: FieldMarkTarget) => void;
  markHalls?: readonly MarkHall[];
  onTaskOpen: (taskId: string, referenceKind?: FieldChatReferenceKind) => void;
  taskHref?: (taskId: string, referenceKind?: FieldChatReferenceKind) => string | undefined;
  booths?: readonly FieldChatBooth[];
  onSearchBooths?: (query: string, signal: AbortSignal) => Promise<readonly FieldChatBooth[]>;
  preferredBoothMapId?: string;
  onBoothOpen?: (booth: FieldChatBooth, gesture: FieldGesture, target?: HTMLElement) => void;
  resolveBoothReference?: (taskId: string) => FieldChatBooth | undefined;
  active?: boolean;
  onMention?: (message: FieldChatMessage) => void;
  onBoothMessages?: (messages: readonly FieldChatMessage[], eventDay?: string | null) => void;
};

const emptyBooths: readonly FieldChatBooth[] = [];
const emptyComposer: ChatComposer = { text: '', picks: [] };
const boothChoiceStep = 50;
const noIds: ReadonlySet<string> = new Set();
/** Long enough for the 220ms rise to finish, short enough that a hidden tab does not replay it later. */
const enterHoldMs = 700;
/** A reconnect can deliver a backlog; only the newest few rows rise. */
const enterBurstLimit = 6;
const sendDeadlineMs = 45_000;
/**
 * Unresolved text sends outlive a room view: switching rooms, a requested-message jump or a day change
 * remounts ChatRoom, and the rows must come back as recoverable instead of silently disappearing.
 * Keyed per account and room; an entry leaves once its room has nothing pending.
 */
const chatOptimisticStores = new Map<string, OptimisticChatStore>();
function chatOptimisticKey(teamId: string, eventId: string, userId: string, roomId: string) {
  return `${teamId}:${eventId}:${userId}:${roomId}`;
}
/** A send whose request was cut off has an unknown outcome; it waits as a failed row for the same-operation retry. */
function settleUnconfirmedSends(entries: readonly OptimisticSendEntry[]) {
  const unconfirmedText = getFieldDeepTranslator(getLocale())('chatUnconfirmedSend');
  let next = [...entries];
  for (const entry of entries) {
    if (entry.status === 'sending') next = markOptimisticSendFailed(next, entry.operationId, unconfirmedText);
  }
  return next;
}

function ChatBoothLink({ booth, text, onOpen, onMarkOpen, attachment = false }: {
  booth: FieldChatBooth; text: string; onOpen: NonNullable<FieldChatProps['onBoothOpen']>;
  onMarkOpen?: () => void; attachment?: boolean;
}) {
  const { locale } = useFieldDeepMessages();
  const boothStatuses = fieldDeepChatBoothStatusLabels(locale);
  const gesture = useFieldGesture({
    scope: fieldChatBoothKey(booth),
    onSingle: target => onMarkOpen ? onMarkOpen() : onOpen(booth, 'single', target),
    onDouble: target => onOpen(booth, 'double', target),
    onHold: target => onOpen(booth, 'hold', target),
  });
  const label = [text, booth.hallName, boothStatuses[booth.status]].filter(Boolean).join(' · ');
  return <button type="button" className={attachment ? 'field-chat-task field-chat-booth-link' : 'field-chat-booth-link'}
    data-status={booth.status} aria-label={label} title={label} {...gesture}>
    {attachment && <Link2 size={16} aria-hidden="true" />}{text}
  </button>;
}

function ChatHallLink({ label, target, onOpen }: {
  label: string; target?: FieldMarkTarget; onOpen?: FieldChatProps['onMarkOpen'];
}) {
  const { t } = useFieldDeepMessages();
  return target && onOpen
    ? <button type="button" className="field-chat-hall-link" aria-label={t('chatLocateHallAria', { label })}
      onClick={() => onOpen(target)}>{label}</button>
    : <span className="field-chat-hall-link">{label}</span>;
}

function ChatDialog({ open, title, blocked = false, onClose, children }: {
  open: boolean; title: string; blocked?: boolean; onClose: () => void; children: ReactNode;
}) {
  const { t } = useFieldDeepMessages();
  if (!open) return null;
  return <FieldNavDialog className="field-chat-dialog" title={title} onDismiss={() => { if (!blocked) onClose(); }}>
    <header><h2>{title}</h2><button type="button" className="field-icon-button" aria-label={t('chatCloseDialogAria', { title })} disabled={blocked} onClick={onClose}><X size={20} /></button></header>
    {children}
  </FieldNavDialog>;
}

export default function FieldChat(props: FieldChatProps) {
  const { t } = useFieldDeepMessages();
  const imageOutbox = useFieldChatImageOutbox(props.client, props, cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local');
  const failures = imageOutbox.entries.filter(job => job.state === 'failed');
  const count = failures.length;
  const latest = failures.at(-1);
  const failureRoom = latest?.input.roomId;
  const failedOperation = latest?.id;
  const failedDay = latest?.eventDay;
  const notifyFailure = useRef(props.onImageFailureChange);
  notifyFailure.current = props.onImageFailureChange;
  useEffect(() => {
    notifyFailure.current?.(failureRoom && failedOperation ? { count, roomId: failureRoom, operationId: failedOperation, eventDay: failedDay } : null);
  }, [count, failureRoom, failedOperation, failedDay]);
  if (props.eventDay === undefined) {
    return <section className="field-chat" hidden={props.active === false} aria-label={t('chatSectionAria')}><p>{t('chatLoadingEventDay')}</p></section>;
  }
  return <RoomSelection key={`${props.teamId}:${props.eventId}:${props.userId}:${props.eventDay}`} {...props} imageOutbox={imageOutbox} eventDay={props.eventDay} />;
}

type ChatDayProps = FieldChatProps & { eventDay: string | null; imageOutbox: ChatImageOutbox };

function RoomSelection(props: ChatDayProps) {
  const { locale, t } = useFieldDeepMessages();
  const tRef = useRef(t);
  tRef.current = t;
  const {
    client, teamId, eventId, userId, eventDay, activeHallId = null, autoFollowMapChatRoom = true,
    onAutoFollowMapChatRoomChange, requestedRoomId, onRequestedRoomConsumed, requestedMessage, active = true,
  } = props;
  const scope = useMemo(() => ({ teamId, eventId, userId }), [teamId, eventId, userId]);
  const mapContext: FieldChatMapContext = useMemo(() => ({ hallId: activeHallId ?? null, eventDay }), [activeHallId, eventDay]);
  const storageKey = `stallrun:chat-room:${teamId}:${eventId}:${userId}:${eventDay ?? 'undated'}`;
  const [roomId, setRoomId] = useState(() => {
    if (requestedMessage) return requestedMessage.roomId;
    if (requestedRoomId) return requestedRoomId;
    try { return localStorage.getItem(storageKey) ?? ''; } catch { return ''; }
  });
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof loadFieldChatRooms>>>();
  const [error, setError] = useState('');
  const [managementError, setManagementError] = useState('');
  const [managementNotice, setManagementNotice] = useState('');
  const [sending, setSending] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [managerPanel, setManagerPanel] = useState<'venue' | 'main' | 'edit'>();
  const [managerOpen, setManagerOpen] = useState(false);
  const [roomManagerModalOpen, setRoomManagerModalOpen] = useState(false);
  const roomTriggerRef = useRef<HTMLButtonElement>(null);
  const [editorBusy, setEditorBusy] = useState(false);
  const [grants, setGrants] = useState<FieldChatMainGrant[]>();
  const controller = useRef<AbortController>(null);
  const catalogVersion = useRef(0);
  const refresh = useRef<() => void>(() => {});
  const handledRequest = useRef<string>(undefined);
  const autoFollowStateRef = useRef(createFieldChatAutoFollowState());
  const prevAutoFollowEnabledRef = useRef(autoFollowMapChatRoom);
  const pendingJustEnabledRef = useRef(false);
  const dayRoom = catalog?.rooms.find(item => item.kind === 'day');
  const stableFallbackRoom = useMemo(
    () => dayRoom ?? catalog?.rooms.find(item => item.kind === 'main') ?? catalog?.rooms[0],
    [catalog?.rooms, dayRoom],
  );
  const fallbackRoom = useMemo(
    () => (autoFollowMapChatRoom ? (resolveAutoFollowChatRoom(catalog?.rooms ?? [], mapContext) ?? stableFallbackRoom) : stableFallbackRoom),
    [autoFollowMapChatRoom, catalog?.rooms, mapContext, stableFallbackRoom],
  );
  const messageRoom = catalog?.rooms.find(item => item.id === requestedMessage?.roomId);
  const draftMark = props.sharedDraft?.mark;
  const draftMap = draftMark && props.markHalls?.find(hall => hall.mapId === draftMark.mapId);
  const markRoom = draftMark && (!draftMap || draftMap.eventDay === eventDay)
    ? (resolveAutoFollowChatRoom(catalog?.rooms ?? [], { hallId: draftMark.hallId, eventDay }) ?? dayRoom ?? fallbackRoom)
    : undefined;
  const room = messageRoom ?? markRoom ?? catalog?.rooms.find(item => item.id === roomId) ?? fallbackRoom;
  const presenceRoom = dayRoom ?? fallbackRoom;
  const presenceRoomId = presenceRoom?.id;
  const presenceScope = useMemo(() => presenceRoomId ? { ...scope, roomId: presenceRoomId } : undefined, [scope, presenceRoomId]);
  const editRoom = room && (room.kind === 'day' || room.kind === 'venue') ? room : undefined;
  const managementBlocked = busy || editorBusy;
  const newVenues = catalog?.venueOptions.filter(venue => !catalog.rooms.some(item => item.venueId === venue.id)) ?? [];
  const availableRoomIds = catalog?.rooms.map(item => item.id).sort().join(',') ?? '';
  const selectedRoomId = useRef(room?.id);
  selectedRoomId.current = room?.id;
  const mentionHandler = useRef(props.onMention);
  mentionHandler.current = props.onMention;
  const boothMessageHandler = useRef(props.onBoothMessages);
  boothMessageHandler.current = props.onBoothMessages;
  const observeOtherRooms = Boolean(props.onMention || props.onBoothMessages);
  const notified = useRef(new Set<string>());
  const checkedBoothMessages = useRef(new Set<string>());
  const checkedRooms = useRef(new Set<string>());
  const roomCursors = useRef(new Map<string, string>());
  const notifyMention = useCallback((message: FieldChatMessage, historical = false) => {
    if (notified.current.has(message.id)) return;
    notified.current.add(message.id);
    if (!historical && !message.mark && !message.marks?.length) mentionHandler.current?.({ ...message, body: fieldChatBoothPlainText(message.body) });
  }, []);
  const notifyBoothMessages = useCallback((messages: readonly FieldChatMessage[], day?: string | null) => {
    const handler = boothMessageHandler.current;
    if (!handler) return;
    const checked = checkedBoothMessages.current;
    const unseen = messages.filter(message => {
      if (checked.has(message.id)) return false;
      checked.add(message.id);
      return true;
    });
    if (checked.size > 4096) checkedBoothMessages.current = new Set([...checked].slice(-2048));
    if (unseen.length) handler(unseen, day);
  }, []);
  useEffect(() => {
    if (!active || !catalog?.canManage) { setManagerOpen(false); setManagerPanel(undefined); setRoomManagerModalOpen(false); }
  }, [active, catalog?.canManage]);

  useEffect(() => {
    if (!requestedRoomId) {
      handledRequest.current = undefined;
    } else if (catalog?.rooms.some(item => item.id === requestedRoomId) && handledRequest.current !== requestedRoomId) {
      handledRequest.current = requestedRoomId;
      autoFollowStateRef.current = recordManualChatRoomSelect(autoFollowStateRef.current, mapContext, requestedRoomId);
      setRoomId(requestedRoomId);
      setManagerOpen(false);
      setManagerPanel(undefined);
      onRequestedRoomConsumed?.();
    }
  }, [catalog, requestedRoomId, onRequestedRoomConsumed, mapContext]);
  useEffect(() => {
    if (!requestedMessage || !messageRoom) return;
    autoFollowStateRef.current = recordManualChatRoomSelect(autoFollowStateRef.current, mapContext, messageRoom.id);
    setRoomId(messageRoom.id);
    setManagerOpen(false);
    setManagerPanel(undefined);
  }, [messageRoom?.id, requestedMessage, mapContext]);
  useEffect(() => {
    if (!markRoom || requestedMessage) return;
    autoFollowStateRef.current = recordManualChatRoomSelect(autoFollowStateRef.current, mapContext, markRoom.id);
    setRoomId(markRoom.id);
  }, [markRoom?.id, requestedMessage, mapContext]);
  useEffect(() => {
    const justEnabled = !prevAutoFollowEnabledRef.current && autoFollowMapChatRoom;
    prevAutoFollowEnabledRef.current = autoFollowMapChatRoom;
    if (justEnabled) pendingJustEnabledRef.current = true;
    if (!autoFollowMapChatRoom) pendingJustEnabledRef.current = false;
    if (!catalog?.rooms.length) return;
    if (requestedMessage && messageRoom) return;
    if (requestedRoomId && catalog.rooms.some(item => item.id === requestedRoomId) && handledRequest.current !== requestedRoomId) return;
    if (markRoom && !requestedMessage) return;
    // Defer automatic switching while messages are sending or the composer holds an unsent draft.
    if (sending || hasDraft) return;
    const consumeJustEnabled = pendingJustEnabledRef.current;
    pendingJustEnabledRef.current = false;
    const result = reconcileAutoFollowChatRoom(autoFollowStateRef.current, {
      enabled: autoFollowMapChatRoom,
      context: mapContext,
      rooms: catalog.rooms,
      currentRoomId: roomId || null,
      justEnabled: consumeJustEnabled,
    });
    autoFollowStateRef.current = result.nextState;
    if (result.didAutoSwitch && result.nextRoomId && result.nextRoomId !== roomId) {
      setRoomId(result.nextRoomId);
    } else if (!autoFollowMapChatRoom && (!roomId || !catalog.rooms.some(item => item.id === roomId)) && stableFallbackRoom) {
      setRoomId(stableFallbackRoom.id);
    }
  }, [autoFollowMapChatRoom, catalog?.rooms, mapContext, roomId, requestedMessage, messageRoom, requestedRoomId, markRoom, sending, hasDraft, stableFallbackRoom]);
  useEffect(() => {
    if (!room) return;
    try { localStorage.setItem(storageKey, room.id); } catch { /* storage can be unavailable */ }
  }, [storageKey, room?.id]);
  useEffect(() => {
    const session = new AbortController();
    controller.current = session;
    let loading = false;
    async function load() {
      if (loading || session.signal.aborted) return;
      loading = true;
      const version = catalogVersion.current;
      try {
        const next = await loadFieldChatRooms(client, scope, eventDay, session.signal);
        if (!session.signal.aborted && version === catalogVersion.current) { setCatalog(next); setError(''); }
      } catch (cause) {
        if (session.signal.aborted || version !== catalogVersion.current) return;
        if (cause instanceof FieldChatError && cause.denied) setCatalog(undefined);
        setError(cause instanceof Error ? cause.message : tRef.current('chatLoadRoomsError'));
      } finally { loading = false; }
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    refresh.current = () => void load();
    const timer = window.setInterval(onVisible, 15_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', refresh.current);
    void load();
    return () => {
      session.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', refresh.current);
    };
  }, [client, scope, eventDay]);

  const deliverBackgroundMessages = useEffectEvent((id: string, messages: readonly FieldChatMessage[]) => {
    const syncedRoom = catalog?.rooms.find(item => item.id === id);
    if (syncedRoom) notifyBoothMessages(messages, isCrossDayChatRoom(syncedRoom) ? undefined : syncedRoom.eventDay);
    const historical = !checkedRooms.current.has(id);
    checkedRooms.current.add(id);
    for (const message of messages) {
      if (message.mentioned) notifyMention(message, historical);
    }
  });
  useEffect(() => {
    const rooms = new Set(availableRoomIds ? availableRoomIds.split(',') : []);
    for (const id of checkedRooms.current) {
      if (!rooms.has(id)) {
        checkedRooms.current.delete(id);
        roomCursors.current.delete(id);
      }
    }
    if (!rooms.size || !observeOtherRooms) return;
    const session = new AbortController();
    const reading = new Set<string>();
    const queued = new Set<string>();
    async function sync(id: string) {
      if (id === selectedRoomId.current || session.signal.aborted) return;
      if (reading.has(id)) { queued.add(id); return; }
      reading.add(id);
      try {
        const roomScope = { ...scope, roomId: id };
        let cursor = roomCursors.current.get(id);
        for (;;) {
          const page = await loadFieldChat(client, roomScope, cursor === undefined ? {} : { after: cursor }, session.signal);
          if (session.signal.aborted || id === selectedRoomId.current) return;
          const latest = page.at(-1)?.sequence ?? cursor ?? '0';
          deliverBackgroundMessages(id, page);
          roomCursors.current.set(id, latest);
          // History returns the newest window. Only forward reads can have more pages.
          if (cursor === undefined || page.length < 50 || latest === cursor) break;
          cursor = latest;
        }
      } catch {
        // The room catalog refresh removes revoked rooms. The next check retries network failures.
      } finally {
        reading.delete(id);
        if (queued.delete(id)) void sync(id);
      }
    }
    const refreshMentions = () => {
      if (document.visibilityState === 'visible') {
        for (const id of rooms) void sync(id);
      }
    };
    const channel = client.channel(`field-chat-mentions:${teamId}:${eventId}:${operationId()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'field_chat_messages', filter: `event_id=eq.${eventId}` }, change => {
        const id = change.new.room_id;
        if (typeof id === 'string' && rooms.has(id)) void sync(id);
      })
      .subscribe();
    const timer = window.setInterval(refreshMentions, 24_000);
    document.addEventListener('visibilitychange', refreshMentions);
    window.addEventListener('online', refreshMentions);
    refreshMentions();
    return () => {
      session.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshMentions);
      window.removeEventListener('online', refreshMentions);
      void client.removeChannel(channel);
    };
  }, [client, scope, teamId, eventId, availableRoomIds, observeOtherRooms]);

  async function manage(operation: (signal?: AbortSignal) => Promise<void>) {
    if (managementBlocked) return;
    setBusy(true);
    setManagementError('');
    setManagementNotice('');
    const signal = controller.current?.signal;
    try { await operation(signal); }
    catch (cause) {
      if (!signal?.aborted) setManagementError(cause instanceof Error ? cause.message : tRef.current('chatOpFailedError'));
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  function openManagement(panel: 'venue' | 'main' | 'edit') {
    setManagementError('');
    setManagementNotice('');
    setManagerPanel(panel);
    setManagerOpen(true);
    if (panel === 'main') {
      void manage(async signal => { setGrants(await loadFieldChatMainGrants(client, scope, signal)); });
    }
  }

  function updateRoom(next: FieldChatRoom) {
    catalogVersion.current++;
    setCatalog(previous => previous && { ...previous, rooms: previous.rooms.map(item => item.id === next.id ? next : item) });
  }

  const autoFollowLabel = locale === 'zh-CN' ? '自动跟随当前地图切换聊天室' : t('chatAutoFollowMap');
  const mainRoomGrantsLabel = locale === 'zh-CN' ? '主聊天室与跨日权限' : t('chatMainRoomGrants');
  const retryLabel = locale === 'zh-CN' ? '重试' : t('chatRetryBtn');
  const dialogTitle = managerPanel === 'edit' ? (editRoom?.kind === 'day' ? t('chatEditDayRoom') : t('chatEditVenueRoom'))
    : managerPanel === 'venue' ? t('chatAddVenueRoom')
    : managerPanel === 'main' ? mainRoomGrantsLabel
    : t('chatRoomManageTitle');
  const roomControls = <div className="field-chat-room-controls">
    <Menu>
      <MenuTrigger
        render={<button ref={roomTriggerRef} type="button" className="field-chat-room-trigger"
          aria-label={room ? t('chatRoomTriggerAria', { label: room.label }) : t('chatRoomFallback')}
          disabled={sending || managementBlocked} />}
      >
        <span>{room?.label ?? t('chatRoomFallback')}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent scene="expressive" align="start" className="field-chat-room-menu">
        <MenuRadioGroup value={room?.id ?? ''} onValueChange={nextId => {
          if (!nextId) return;
          if (requestedMessage) props.onRequestedMessageConsumed?.();
          autoFollowStateRef.current = recordManualChatRoomSelect(autoFollowStateRef.current, mapContext, nextId);
          setRoomId(nextId);
          setManagerPanel(undefined);
          setManagerOpen(false);
        }}>
          {catalog?.rooms.map(item => {
            const meta = formatChatRoomMenuMeta(item, t);
            return (
              <MenuRadioItem key={item.id} value={item.id} closeOnClick={true}>
                <span className="flex flex-col gap-0.5 min-w-0">
                  <span className="truncate font-medium">{item.label}</span>
                  {meta && <span className="truncate text-[11px] text-ink-muted">{meta}</span>}
                </span>
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuCheckboxItem
          checked={autoFollowMapChatRoom}
          closeOnClick={false}
          disabled={sending || managementBlocked || !onAutoFollowMapChatRoomChange}
          onCheckedChange={checked => onAutoFollowMapChatRoomChange?.(checked)}
        >
          {autoFollowLabel}
        </MenuCheckboxItem>
        {catalog?.canManage && <>
          <MenuSeparator />
          <MenuGroup>
            <MenuGroupLabel>{t('chatRoomManageTitle')}</MenuGroupLabel>
            <MenuItem disabled={managementBlocked} onClick={() => setRoomManagerModalOpen(true)}>
              {t('chatManageEventRooms')}
            </MenuItem>
            {editRoom && <MenuItem disabled={managementBlocked} onClick={() => openManagement('edit')}>
              {editRoom.kind === 'day' ? t('chatEditDayRoom') : t('chatEditVenueRoom')}
            </MenuItem>}
            {newVenues.length > 0 && <MenuItem disabled={managementBlocked} onClick={() => openManagement('venue')}>
              {t('chatAddVenueRoom')}
            </MenuItem>}
            <MenuItem disabled={managementBlocked} onClick={() => openManagement('main')}>
              {mainRoomGrantsLabel}
            </MenuItem>
          </MenuGroup>
        </>}
      </MenuContent>
    </Menu>
    <ChatDialog open={active && Boolean(catalog?.canManage) && managerOpen} title={dialogTitle} blocked={managementBlocked}
      onClose={() => {
        setManagerOpen(false);
        setManagerPanel(undefined);
        queueMicrotask(() => {
          const el = roomTriggerRef.current;
          if (el?.isConnected && !el.closest('[inert]')) el.focus({ preventScroll: true });
        });
      }}>
    {catalog?.canManage && managerPanel === 'edit' && editRoom && <FieldChatRoomEditor
      client={client} scope={scope} eventDay={eventDay} venueId={editRoom.venueId ?? undefined}
      catalog={catalog} disabled={busy || sending} onBusyChange={setEditorBusy} onChange={updateRoom} />}
    {catalog?.canManage && managerPanel === 'venue' && eventDay && <FieldChatVenueRoomForm
      venues={newVenues} disabled={managementBlocked || sending} busy={busy} onSubmit={(name, venueId) => {
      const venue = newVenues.find(item => item.id === venueId);
      if (!venue) return;
      void manage(async signal => {
        const id = await createFieldChatVenueRoom(client, scope, eventDay, venueId, name, signal);
        if (signal?.aborted) return;
        const created: FieldChatRoom = { id, kind: 'venue', eventDay, venueId, label: name.trim(), customName: name.trim(), defaultLabel: venue.name };
        catalogVersion.current++;
        // This is an acknowledged server write. Keep it visible if the following read fails.
        setCatalog(previous => previous && { ...previous, rooms: [...previous.rooms.filter(item => item.id !== id), created] });
        setRoomId(id);
        setManagerPanel(undefined);
        setManagementNotice(tRef.current('chatVenueCreatedNotice'));
        try {
          const nextCatalog = await loadFieldChatRooms(client, scope, eventDay, signal);
          if (!signal?.aborted) { catalogVersion.current++; setCatalog(nextCatalog); }
        } catch (cause) {
          if (signal?.aborted) return;
          if (cause instanceof FieldChatError && cause.denied) setCatalog(undefined);
          setManagementNotice(tRef.current('chatVenueCreatedRefreshNotice'));
          setManagementError(cause instanceof Error ? cause.message : tRef.current('chatRefreshRoomsError'));
        }
      });
    }} />}
    {catalog?.canManage && managerPanel === 'main' && <div className="field-chat-main-grants" aria-label={t('chatMainGrantsAria')}>
      <p className="field-chat-main-grants-hint">{t('chatMainGrantsHint')}</p>
      {grants?.length === 0 && <p>{t('chatNoSingleDayMembers')}</p>}
      {grants?.map(member => <label key={member.userId}>
        <input type="checkbox" checked={member.granted} disabled={managementBlocked} onChange={event => {
          const granted = event.target.checked;
          void manage(async signal => { setGrants(await setFieldChatMainGrant(client, scope, member.userId, granted, signal)); });
        }} />
        {member.displayName}
      </label>)}
    </div>}
    {managementNotice && <p role="status">{managementNotice}</p>}
    {managementError && <><p role="alert">{managementError}</p>
      <button type="button" className="text-button" disabled={managementBlocked} onClick={() => {
        void manage(async signal => {
          const nextCatalog = await loadFieldChatRooms(client, scope, eventDay, signal);
          if (signal?.aborted) return;
          catalogVersion.current++;
          setCatalog(nextCatalog);
          setManagementNotice(tRef.current('chatRoomsUpdatedNotice'));
        });
      }}>{t('chatRefreshRoomsBtn')}</button>
    </>}
    </ChatDialog>
    {roomManagerModalOpen && active && catalog?.canManage && (
      <Suspense fallback={null}>
        <FieldChatRoomManagerModal
          open={roomManagerModalOpen}
          onOpenChange={setRoomManagerModalOpen}
          client={client}
          scope={scope}
          disabled={sending}
          initialEventDay={eventDay}
          onRoomsChanged={() => refresh.current()}
        />
      </Suspense>
    )}
  </div>;

  if (!room) return <section className="field-chat" hidden={!active} aria-label={t('chatSectionAria')}>
    <p role="status">{error || (catalog ? t('chatDayRoomUnavailable') : t('chatLoadingRooms'))}</p>
    {(error || catalog) && <button type="button" className="text-button" onClick={() => refresh.current()}>{retryLabel}</button>}
  </section>;
  const reference = props.sharedTask;
  const waitsForRoom = reference?.referenceKind === 'booth' && reference.eventDay !== undefined && reference.eventDay !== eventDay;
  return <>
    {active && props.roomControlsTarget && createPortal(roomControls, props.roomControlsTarget)}
    {active && presenceRoom && presenceScope && <FieldChatRoomPresence key={`presence:${presenceRoom.id}`} client={client} scope={presenceScope}
      roomLabel={presenceRoom.label} target={props.roomMembersTarget} />}
    <ChatRoom key={room.id} {...props} sharedTask={waitsForRoom ? undefined : reference}
      sharedDraft={draftMark && (!markRoom || messageRoom) ? undefined : props.sharedDraft}
      requestedMessage={requestedMessage?.roomId === room.id ? requestedMessage : undefined}
      unavailableMessageRoom={Boolean(requestedMessage && !messageRoom)}
      roomId={room.id} boothRoomDay={isCrossDayChatRoom(room) ? undefined : room.eventDay}
      onSendingChange={setSending} onDraftChange={setHasDraft} onMention={notifyMention} onBoothMessages={notifyBoothMessages} />
  </>;
}

function ChatRoom({
  client, teamId, eventId, userId, roomId, onSendingChange, onDraftChange, sharedTask, onSharedTaskConsumed,
  sharedDraft, onSharedDraftConsumed, onTaskOpen, taskHref, booths = emptyBooths, onSearchBooths, preferredBoothMapId, onBoothOpen, onMarkOpen,
  markHalls = [],
  resolveBoothReference, eventDay, boothRoomDay, active = true, onMention, onBoothMessages, requestedMessage, onRequestedMessageConsumed,
  unavailableMessageRoom, imageOutbox, mapBoothHyphenated,
}: FieldChatProps & {
  imageOutbox: ChatImageOutbox;
  roomId: string; boothRoomDay?: string | null; unavailableMessageRoom: boolean;
  onSendingChange: (sending: boolean) => void;
  onDraftChange: (hasDraft: boolean) => void;
}) {
  const hyphenated = useFieldBoothHyphenation(teamId, eventId, mapBoothHyphenated);
  const displayCode = useBoothCodeDisplay(hyphenated);
  const taskBadge = useCallback((label: string) => {
    const end = label.indexOf(' · ');
    return end < 0 ? displayCode(label) : displayCode(label.slice(0, end)) + label.slice(end);
  }, [displayCode]);
  const markBadge = useCallback((mark: FieldMarkTarget) => fieldMarkLabel({
    ...mark, boothNumber: mark.boothNumber === null ? null : displayCode(mark.boothNumber),
  }), [displayCode]);
  const { locale, t } = useFieldDeepMessages();
  const tRef = useRef(t);
  tRef.current = t;
  const allMembers = useMemo<Mention>(() => ({ kind: 'all', id: 'all', label: t('chatMentionAll') }), [t]);
  const chatAttachMenuActions = useMemo<readonly UnifiedComposerAttachCommand[]>(() => [
    { id: 'hd', label: t('chatAttachHd'), icon: 'hd', picker: 'hd' },
    { id: 'camera', label: t('chatAttachCamera'), icon: 'camera', picker: 'camera' },
    { id: 'album', label: t('chatAttachAlbum'), icon: 'album', picker: 'album' },
  ], [t]);
  const unconfirmedSendText = t('chatUnconfirmedSend');
  const restoreBlockedText = t('chatRestoreBlockedHint');
  const retryLabel = locale === 'zh-CN' ? '重试' : t('chatRetryBtn');
  const scope = useMemo(() => ({ teamId, eventId, userId, roomId }), [teamId, eventId, userId, roomId]);
  const loadAttachment = useCallback((path: string, signal: AbortSignal) =>
    downloadFieldChatImage(client, scope, path, signal), [client, scope]);
  const [messages, setMessages] = useState<FieldChatMessage[]>([]);
  const latestMessages = useRef(messages);
  latestMessages.current = messages;
  const messageIds = useMemo(() => new Set(messages.map(message => message.id)), [messages]);
  const [archive, setArchive] = useState<{ messages: FieldChatMessage[]; older: boolean }>();
  const currentArchive = useRef(archive);
  currentArchive.current = archive;
  const [jump, setJump] = useState<FieldChatMessageTarget>();
  const [highlightedMessage, setHighlightedMessage] = useState<string>();
  const [jumpError, setJumpError] = useState('');
  const [jumpAttempt, setJumpAttempt] = useState(0);
  const messageConsumed = useRef(onRequestedMessageConsumed);
  messageConsumed.current = onRequestedMessageConsumed;
  const visibleMessages = archive?.messages ?? messages;
  const [status, setStatus] = useState<'loading' | 'connected' | 'refreshing' | 'offline' | 'denied'>('loading');
  const [error, setError] = useState('');
  const [errorOpen, setErrorOpen] = useState(false);
  const [older, setOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [composer, setComposer] = useState<ChatComposer>(emptyComposer);
  const body = composer.text;
  const [task, setTask] = useState<SharedTask | null>(null);
  const [mark, setMark] = useState<FieldMarkTarget>();
  const [kind, setKind] = useState<FieldChatMessage['kind']>('message');
  const [hdImages, setHdImages] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [selected, setSelected] = useState<Mention[]>([]);
  const [mentions, setMentions] = useState<FieldChatMember[]>([]);
  const [halls, setHalls] = useState<FieldChatHall[]>([]);
  const [mentionError, setMentionError] = useState('');
  const [query, setQuery] = useState<ChatQuery>();
  const [boothIndex, setBoothIndex] = useState(-1);
  const [boothLimit, setBoothLimit] = useState(boothChoiceStep);
  const boothListId = useId();
  const [pending, setPending] = useState<PendingChatSend>();
  // Text sends render at once as optimistic rows and leave in submission order.
  // The server row reuses the operation id, so any read that returns it confirms the row.
  // Unresolved rows from an earlier visit to this room come back from the module store.
  const optimisticStoreKey = chatOptimisticKey(teamId, eventId, userId, roomId);
  const [optimisticStore] = useState<OptimisticChatStore>(() => {
    const stored = chatOptimisticStores.get(optimisticStoreKey);
    return stored ? { entries: settleUnconfirmedSends(stored.entries), payloads: stored.payloads } : { entries: [], payloads: new Map() };
  });
  const [optimisticEntries, setOptimisticEntries] = useState<OptimisticSendEntry[]>(optimisticStore.entries);
  const latestOptimistic = useRef(optimisticEntries);
  latestOptimistic.current = optimisticEntries;
  const optimisticPayloads = useRef(optimisticStore.payloads);
  const optimisticInFlight = useRef(new Set<string>());
  const sendQueue = useRef<Promise<void>>(Promise.resolve());
  // A read that confirms an in-flight operation releases the serialized queue at once instead of
  // leaving it blocked on a stalled HTTP response until the send deadline.
  const confirmWaiters = useRef(new Map<string, () => void>());
  const optimisticSending = optimisticEntries.some(entry => entry.status === 'sending');
  // Rows that rise once on arrival. Ids leave the set after the animation so tab switches never replay it.
  const [enteringIds, setEnteringIds] = useState<ReadonlySet<string>>(noIds);
  const enterTimers = useRef(new Set<number>());
  const activeRef = useRef(active);
  activeRef.current = active;
  const [draggingImage, setDraggingImage] = useState(false);
  const chatPanel = useRef<HTMLElement>(null);
  const imageDragActive = useRef(false);
  const dragLeaveTimer = useRef<number | undefined>(undefined);
  const [stagingImages, setStagingImages] = useState(false);
  const [restoredId, setRestoredId] = useState<string>();
  // A rejected send hands its draft back only when that cannot overwrite newer typing.
  const composerIdle = useRef(true);
  composerIdle.current = !body.trim() && !task && !mark && !files.length && !restoredId && pending === undefined && !stagingImages;
  const composerIdleNow = composerIdle.current;
  const [profileTarget, setProfileTarget] = useState<MemberProfileCardTarget | null>(null);
  const roomJobs = useMemo(() => imageOutbox.entries.filter(job => job.input.roomId === roomId), [imageOutbox.entries, roomId]);
  const latestRoomJobs = useRef(roomJobs);
  latestRoomJobs.current = roomJobs;
  const seenJobIds = useRef<Set<string>>(undefined);
  // Every image job this view has shown as a queued card. Its server row replaces the card without rising again,
  // even after the outbox already dropped the job.
  const seenQueuedJobIds = useRef(new Set<string>());
  const activeMentionRanges = useMemo(() => findFieldChatMentions(body, selected.map(item => item.label)), [body, selected]);
  const hallDraftRanges = activeMentionRanges.filter(range => selected.some(item => item.kind === 'hall' && item.label === range.label));
  const inlineDraftMark = mark && mark.boothId === null && selected.some(item => item.kind === 'hall' && item.id === mark.hallId
    && hallDraftRanges.some(range => range.label === item.label));
  const attachmentMark = inlineDraftMark ? undefined : mark;
  const hasAttachments = kind === 'rescue' || Boolean(task || attachmentMark) || files.length > 0 || Boolean(error) || Boolean(restoredId);
  // Staged images live in the composer's thumbnail tray; the floating chip row carries everything else.
  const hasComposerChips = kind === 'rescue' || Boolean(task || attachmentMark) || Boolean(error) || Boolean(restoredId)
    || pending?.source === 'drop';
  // Local blob previews for the staged images. URLs survive while their File stays staged and are
  // revoked once the file leaves the tray (removal, send, room switch) or the chat unmounts.
  const filePreviewStore = useRef(new Map<File, string>());
  const stagedFileKeys = useRef(new WeakMap<File, string>());
  const stagedFileKey = (file: File) => {
    let key = stagedFileKeys.current.get(file);
    if (!key) {
      key = operationId();
      stagedFileKeys.current.set(file, key);
    }
    return key;
  };
  const [filePreviews, setFilePreviews] = useState<ReadonlyMap<File, string>>(() => new Map());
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
  const refresh = useRef<(mentionCheck?: boolean) => void>(() => {});
  const session = useRef<AbortController>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const draftUnderline = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const ignoreImeBreakUntil = useRef(0);
  const ignoreCandidateSubmitUntil = useRef(0);
  const transcript = useRef<HTMLDivElement>(null);
  const lastTranscriptHeight = useRef(0);
  const restoreScroll = useRef<number | null>(null);
  const followEnd = useRef(true);
  const touchingTranscript = useRef(false);
  const notification = useRef(onMention);
  notification.current = onMention;
  const requestSending = useRef(false);
  const consumedTask = useRef<SharedTask | null>(null);
  const consumedDraft = useRef<FieldChatSharedDraft | null>(null);
  const sharedDraftCaret = useRef<{ body: string; position: number } | null>(null);
  const optionsCheckedAt = useRef(0);
  const optionsLoading = useRef(false);
  const chooseBoothFromKeyboard = useRef<() => boolean>(() => false);
  const canCompose = status !== 'denied';
  const editorDisabled = pending !== undefined || stagingImages || !canCompose;
  const composeRef = useRef<HTMLFormElement>(null);
  const attachmentsRef = useRef<HTMLDivElement>(null);
  // Keyboard sends (Enter, virtual-keyboard line breaks) call the latest draft sender directly.
  const submitDraftRef = useRef<(fromSendButton: boolean) => void>(() => {});
  const dismissSwipeActive = useRef(false);
  const dismissReleaseTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(dismissReleaseTimer.current), []);
  useReverseSwipeDismissKeyboard({
    containerRef: chatPanel, composerRef: composeRef, inputRef: input, enabled: active && canCompose,
    onDismiss: () => {
      // Hold suppression until the dismissing finger actually lifts so a held swipe cannot refocus a short log.
      window.clearTimeout(dismissReleaseTimer.current);
      dismissSwipeActive.current = true;
      setQuery(undefined);
    },
    onDismissEnd: () => {
      window.clearTimeout(dismissReleaseTimer.current);
      dismissReleaseTimer.current = window.setTimeout(() => { dismissSwipeActive.current = false; }, 0);
    },
  });
  useFieldListPull(transcript, active ? 'chat' : undefined, () => {
    if (dismissSwipeActive.current) return;
    const editor = input.current;
    if (!archive && !editorDisabled && editor && !editor.closest('[inert]') && editor !== document.activeElement) {
      editor.focus({ preventScroll: true });
    }
  });
  const venueByHall = useMemo(() => new Map(markHalls.flatMap(hall => hall.venueName ? [[hall.id, hall.venueName] as const] : [])), [markHalls]);
  const [remoteBooths, setRemoteBooths] = useState<readonly FieldChatBooth[]>(emptyBooths);
  const [messageBooths, setMessageBooths] = useState<readonly FieldChatBooth[]>(emptyBooths);
  const attemptedMessageBoothQueries = useRef(new Set<string>());
  const messageBoothHydrationRef = useRef<AbortController | null>(null);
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
      }).catch(() => { /* Keep local active-map and task booth suggestions usable on transient failure. */ });
    }, 160);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [boothQueryText, onSearchBooths]);
  useEffect(() => {
    attemptedMessageBoothQueries.current.clear();
    setMessageBooths(emptyBooths);
    messageBoothHydrationRef.current?.abort();
    const controller = new AbortController();
    messageBoothHydrationRef.current = controller;
    return () => {
      controller.abort();
      if (messageBoothHydrationRef.current === controller) messageBoothHydrationRef.current = null;
    };
  }, [onSearchBooths, roomId]);
  const mergedBooths = useMemo(
    () => (remoteBooths.length || messageBooths.length ? [...messageBooths, ...remoteBooths, ...booths] : booths),
    [booths, remoteBooths, messageBooths],
  );
  const boothLookup = useMemo(() => createFieldChatBoothIndex(mergedBooths), [mergedBooths]);
  useEffect(() => {
    if (!active || !onSearchBooths) return;
    const controller = messageBoothHydrationRef.current;
    if (!controller || controller.signal.aborted) return;
    const accessibleMapIds = markHalls.length ? new Set(markHalls.map(hall => hall.mapId)) : undefined;
    const pending: string[] = [];
    for (const message of visibleMessages) {
      if (!message.body || (!message.body.includes('@@') && !message.body.includes('＠＠'))) continue;
      for (const ref of extractUnresolvedFieldChatBoothRefs(message.body, boothLookup, { eventDay: boothRoomDay })) {
        if (ref.mapId && accessibleMapIds && !accessibleMapIds.has(ref.mapId)) continue;
        const normalized = normalizeFieldChatBoothCode(ref.code);
        if (!normalized || attemptedMessageBoothQueries.current.has(normalized)) continue;
        attemptedMessageBoothQueries.current.add(normalized);
        pending.push(ref.code);
        if (pending.length >= 24) break;
      }
      if (pending.length >= 24) break;
    }
    if (!pending.length) return;
    const queue = [...pending];
    const runWorker = async () => {
      while (queue.length && !controller.signal.aborted) {
        const code = queue.shift()!;
        try {
          const found = await onSearchBooths(code, controller.signal);
          if (controller.signal.aborted || !found.length) continue;
          setMessageBooths(previous => {
            const byKey = new Map<string, FieldChatBooth>();
            for (const item of previous) byKey.set(fieldChatBoothKey(item), item);
            for (const item of found) byKey.set(fieldChatBoothKey(item), item);
            const values = [...byKey.values()];
            return values.length > 400 ? values.slice(-400) : values;
          });
        } catch {
          // Keep displayed chat readable on transient lookup failure.
        }
      }
    };
    for (let i = 0; i < Math.min(3, queue.length); i++) void runWorker();
  }, [active, onSearchBooths, markHalls, visibleMessages, boothLookup, boothRoomDay]);
  const filteredBooths = useMemo(() => query?.kind === 'booth'
    ? filterFieldChatBooths(boothLookup, query.text, { eventDay, mapId: preferredBoothMapId }, boothLimit + 1) : [],
  [boothLookup, query, eventDay, preferredBoothMapId, boothLimit]);
  const boothChoices = filteredBooths.slice(0, boothLimit);
  const hasMoreBooths = filteredBooths.length > boothLimit;
  const hasOptimisticRows = optimisticEntries.length > 0;
  const avatarAuthors = useMemo(() => {
    const authors = visibleMessages
      .filter((message, index) => endsAuthorGroup(visibleMessages, index)
        && message.authorKind !== 'customer_portal' && message.authorId !== null)
      .map(message => message.authorId as string);
    // Optimistic rows carry the own avatar before the server row exists.
    return hasOptimisticRows ? [...authors, userId] : authors;
  }, [visibleMessages, hasOptimisticRows, userId]);
  const avatarUrls = useFieldChatAvatarUrls(client, scope, avatarAuthors);

  // Keep the native editor in charge of selection, IME, keyboard and scrolling.
  // The noninteractive mirror draws only the underline of selected locations.
  const draftRanges = [...hallDraftRanges, ...composer.picks].sort((a, b) => a.start - b.start);
  const hasDraftRanges = draftRanges.length > 0;
  useLayoutEffect(() => {
    const editor = input.current, overlay = draftUnderline.current;
    if (!editor || !overlay || !hasDraftRanges || !active) return;
    function align() {
      if (!editor || !overlay) return;
      // The mirror shares the textarea's --ucc-input-pad-x / --ucc-input-pad-y box (field-chat.css);
      // clientWidth excludes a scrollbar so wrapping matches once the draft grows past the max height.
      overlay.style.width = editor.clientWidth + 'px';
      overlay.scrollTop = editor.scrollTop;
      overlay.scrollLeft = editor.scrollLeft;
    }
    align();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(align) : undefined;
    observer?.observe(editor);
    editor.addEventListener('scroll', align, { passive: true });
    return () => { observer?.disconnect(); editor.removeEventListener('scroll', align); };
  }, [active, hasDraftRanges, body]);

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

  // `arriving` marks live deliveries after the first page. History, older pages and archives never rise,
  // and a row that was already on screen as an optimistic send keeps its node instead of rising again.
  function merge(next: readonly FieldChatMessage[], arriving = false) {
    if (!next.length) return;
    if (arriving && activeRef.current) {
      const known = new Set(latestMessages.current.map(message => message.id));
      for (const entry of latestOptimistic.current) known.add(entry.operationId);
      // A queued image card already rose; its confirmed message takes over without a second entrance.
      for (const job of latestRoomJobs.current) known.add(job.id);
      for (const id of seenQueuedJobIds.current) known.add(id);
      holdEntering(next.filter(message => !known.has(message.id)).slice(-enterBurstLimit).map(message => message.id));
    }
    setMessages(current => mergeFieldChatMessages(current, next));
    releaseConfirmedSends(next.map(message => message.id));
  }

  function releaseConfirmedSends(ids: Iterable<string>) {
    const waiters = confirmWaiters.current;
    if (!waiters.size) return;
    for (const id of ids) {
      const confirm = waiters.get(id);
      if (!confirm) continue;
      waiters.delete(id);
      confirm();
    }
  }

  useEffect(() => {
    const timers = enterTimers.current;
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const resetImageDrag = useCallback(() => {
    window.clearTimeout(dragLeaveTimer.current);
    dragLeaveTimer.current = undefined;
    imageDragActive.current = false;
    setDraggingImage(false);
  }, []);

  useEffect(() => {
    if (!active || editorDisabled) { resetImageDrag(); return; }
    const finishDrag = () => {
      if (imageDragActive.current) resetImageDrag();
    };
    const checkDragTarget = (event: globalThis.DragEvent) => {
      if (imageDragActive.current && event.target instanceof Node && !chatPanel.current?.contains(event.target)) resetImageDrag();
    };
    window.addEventListener('dragend', finishDrag);
    window.addEventListener('drop', finishDrag);
    window.addEventListener('dragover', checkDragTarget, true);
    return () => {
      window.removeEventListener('dragend', finishDrag);
      window.removeEventListener('drop', finishDrag);
      window.removeEventListener('dragover', checkDragTarget, true);
      window.clearTimeout(dragLeaveTimer.current);
    };
  }, [active, editorDisabled, resetImageDrag]);

  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    let cursor: string | undefined;
    let initial = true;
    let denied = false;
    let receiving = false;
    let queued = false;
    let mentionsQueued = false;
    let realtimeReady = false;
    const notified = new Set<string>();

    function receive(next: readonly FieldChatMessage[]) {
      merge(next, !initial);
      if (next.length) onBoothMessages?.(next, boothRoomDay);
      for (const message of next) {
        if (!message.mentioned || notified.has(message.id)) continue;
        notified.add(message.id);
        if (initial) continue;
        notification.current?.(message);
      }
    }
    async function sync(mentionCheck = false) {
      if (controller.signal.aborted || denied) return;
      if (receiving) { queued = true; mentionsQueued ||= mentionCheck; return; }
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
        // A hall mention may become relevant when a member checks in later.
        // Read the recent window again on the periodic or reconnect sync.
        if (mentionCheck && !first) {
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
        if (denied) {
          setMessages([]); setArchive(undefined); setOlder(false);
          // A room this account can no longer read keeps no pending sends, here or in the store.
          optimisticPayloads.current.clear();
          setOptimisticEntries([]);
          chatOptimisticStores.delete(optimisticStoreKey);
        }
        setStatus(denied ? 'denied' : 'offline');
      } finally {
        receiving = false;
        if (queued && !controller.signal.aborted && !denied) {
          const withMentions = mentionsQueued;
          queued = false;
          mentionsQueued = false;
          void sync(withMentions);
        }
      }
    }
    refresh.current = mentionCheck => { void sync(mentionCheck); };
    const channel = client.channel(`field-chat:${teamId}:${eventId}:${roomId}:${operationId()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'field_chat_messages', filter: `room_id=eq.${roomId}` }, () => { void sync(); })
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
  }, [client, scope, teamId, eventId, roomId, boothRoomDay, onBoothMessages, optimisticStoreKey]);

  useEffect(() => {
    // Sending and queued rows both hold 'sending', so a room switch waits for the queue to drain.
    // Failed rows do not trap the user here: the store brings them back when this room reopens.
    onSendingChange(optimisticSending);
    return () => onSendingChange(false);
  }, [optimisticSending, onSendingChange]);
  useEffect(() => {
    onDraftChange(!composerIdleNow || optimisticSending);
    return () => onDraftChange(false);
  }, [composerIdleNow, optimisticSending, onDraftChange]);

  useEffect(() => {
    // Payloads share one Map with the store, so only the entry list needs copying back.
    if (optimisticEntries.length) chatOptimisticStores.set(optimisticStoreKey, { entries: optimisticEntries, payloads: optimisticPayloads.current });
    else chatOptimisticStores.delete(optimisticStoreKey);
  }, [optimisticStoreKey, optimisticEntries]);

  useEffect(() => () => {
    // Leaving aborts the session, which cuts off in-flight and queued sends. Their outcome is unknown,
    // so they return as failed rows for the same-operation retry; a read on remount clears any that landed.
    const stored = chatOptimisticStores.get(optimisticStoreKey);
    if (stored) stored.entries = settleUnconfirmedSends(stored.entries);
  }, [optimisticStoreKey]);

  useEffect(() => {
    const composer = input.current;
    if (!canCompose || !composer) return;
    // Mobile keyboards label their return key "send"; UnifiedChatComposer has no prop for it.
    composer.enterKeyHint = 'send';
    // Some virtual keyboards insert a line break without dispatching keydown.
    function sendOnLineBreak(event: InputEvent) {
      if (event.defaultPrevented || !event.cancelable || event.isComposing || composing.current ||
        (event.inputType !== 'insertLineBreak' && event.inputType !== 'insertParagraph')) return;
      event.preventDefault();
      if (performance.now() < ignoreImeBreakUntil.current) return;
      if (chooseBoothFromKeyboard.current()) {
        ignoreImeBreakUntil.current = performance.now() + 120;
        ignoreCandidateSubmitUntil.current = performance.now() + 120;
        return;
      }
      submitDraftRef.current(false);
    }
    composer.addEventListener('beforeinput', sendOnLineBreak);
    return () => composer.removeEventListener('beforeinput', sendOnLineBreak);
  }, [canCompose]);

  useEffect(() => {
    if (pending || !sharedTask || consumedTask.current === sharedTask) return;
    consumedTask.current = sharedTask;
    setTask(sharedTask);
    onSharedTaskConsumed?.();
  }, [sharedTask, pending, onSharedTaskConsumed]);

  useLayoutEffect(() => {
    if (!active || editorDisabled || !sharedDraft || consumedDraft.current === sharedDraft) return;
    consumedDraft.current = sharedDraft;
    if (sharedDraft.mark) setMark(sharedDraft.mark);
    if (sharedDraft.mention) {
      const mention = sharedDraft.mention;
      setSelected(current => [...current.filter(item => item.id !== mention.id || item.kind !== mention.kind), mention]);
    }
    if (sharedDraft.body) {
      const prefix = body && !body.endsWith('\n') ? body + '\n' : body;
      const next = prefix + sharedDraft.body;
      const pick = sharedDraft.boothPick;
      setComposer({ text: next, picks: pick
        ? [...composer.picks, { ...pick, start: pick.start + prefix.length, end: pick.end + prefix.length }]
        : composer.picks });
      if (sharedDraft.caret !== undefined) {
        sharedDraftCaret.current = { body: next, position: prefix.length + sharedDraft.caret };
      }
      setQuery(undefined);
    }
    setKind(sharedDraft.kind ?? 'message');
    onSharedDraftConsumed?.();
  }, [active, body, composer.picks, editorDisabled, onSharedDraftConsumed, sharedDraft]);

  useLayoutEffect(() => {
    const caret = sharedDraftCaret.current;
    const editor = input.current;
    if (!active || !caret || caret.body !== body || !editor) return;
    sharedDraftCaret.current = null;
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(caret.position, caret.position);
  }, [active, body]);

  useEffect(() => {
    if (!active || !error) setErrorOpen(false);
  }, [active, error]);

  useEffect(() => {
    if (!active || !requestedMessage) return;
    const controller = new AbortController();
    setJumpError('');
    if (latestMessages.current.some(message => message.id === requestedMessage.id)) {
      setArchive(undefined);
      setJump(requestedMessage);
    } else {
      async function openMessage(target: FieldChatMessageTarget) {
        try {
          if (!/^[1-9]\d*$/.test(target.sequence)) throw new Error(tRef.current('chatJumpInvalidError'));
          const after = (BigInt(target.sequence) - 1n).toString();
          const rows = await loadFieldChat(client, scope, { after }, controller.signal);
          if (controller.signal.aborted) return;
          if (!rows.some(message => message.id === target.id && message.sequence === target.sequence)) {
            throw new Error(tRef.current('chatJumpUnreadableError'));
          }
          setArchive(latestMessages.current.some(message => message.id === target.id)
            ? undefined : { messages: rows, older: true });
          setJump(target);
        } catch (cause) {
          if (!controller.signal.aborted) setJumpError(cause instanceof Error ? cause.message : tRef.current('chatJumpOpenError'));
        }
      }
      void openMessage(requestedMessage);
    }
    return () => controller.abort();
  }, [active, client, scope, requestedMessage, jumpAttempt]);

  useLayoutEffect(() => {
    const log = transcript.current;
    if (!active || !log) return;
    if (jump) {
      const anchor = log.querySelector(`[data-chat-message-id="${CSS.escape(jump.id)}"]`);
      if (anchor instanceof HTMLElement) {
        restoreScroll.current = null;
        followEnd.current = false;
        log.scrollTop += anchor.getBoundingClientRect().top - log.getBoundingClientRect().top - 8;
        anchor.focus({ preventScroll: true });
        setHighlightedMessage(jump.id);
        setJump(undefined);
        if (jump === requestedMessage) messageConsumed.current?.();
        return;
      }
    }
    if (restoreScroll.current !== null) {
      log.scrollTop = log.scrollHeight - restoreScroll.current;
      restoreScroll.current = null;
    } else if (followEnd.current && !touchingTranscript.current) {
      // Also runs for a new optimistic row or queued image, which sit after the server messages.
      log.scrollTop = log.scrollHeight;
    }
  }, [visibleMessages, active, hasAttachments, jump, requestedMessage, optimisticEntries.length, roomJobs.length]);

  useLayoutEffect(() => {
    const log = transcript.current;
    if (!active || !log || typeof ResizeObserver === 'undefined') return;
    lastTranscriptHeight.current = log.clientHeight;
    const observer = new ResizeObserver(() => {
      const height = log.clientHeight;
      if (height <= 0 || height === lastTranscriptHeight.current) return;
      lastTranscriptHeight.current = height;
      if (followEnd.current && !touchingTranscript.current && restoreScroll.current === null) {
        const target = Math.max(0, log.scrollHeight - height);
        if (Math.abs(log.scrollTop - target) > 1) log.scrollTop = target;
      }
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, [active]);

  const finishSend = useCallback((source: PendingChatSend['source']) => {
    if (source === 'composer') {
      setComposer(emptyComposer);
      setTask(null);
      setMark(undefined);
      setKind('message');
      setFiles([]);
      setHdImages(false);
      setSelected([]);
    }
    setPending(undefined);
    setError('');
  }, []);

  useEffect(() => {
    if (!pending || !messages.some(message =>
      message.id === pending.input.operationId && message.authorKind !== 'customer_portal' && message.authorId === userId)) return;
    // The stream can confirm a message whose original HTTP response was lost.
    finishSend(pending.source);
  }, [finishSend, messages, pending, userId]);

  useEffect(() => {
    // Any read that returns the operation id confirms the optimistic row, including one
    // that already failed locally after its HTTP response was lost.
    if (!messageIds.size) return;
    releaseConfirmedSends(messageIds);
    for (const id of optimisticPayloads.current.keys()) {
      if (messageIds.has(id)) optimisticPayloads.current.delete(id);
    }
    setOptimisticEntries(current => {
      if (!current.length) return current;
      const next = reconcileOptimisticSendEntries(current, messageIds);
      return next.length === current.length ? current : next;
    });
  }, [messageIds]);

  useEffect(() => {
    const ids = roomJobs.map(job => job.id);
    const seen = seenJobIds.current;
    seenJobIds.current = new Set(ids);
    const shown = seenQueuedJobIds.current;
    for (const id of ids) shown.add(id);
    if (shown.size > 1024) seenQueuedJobIds.current = new Set([...shown].slice(-512));
    // Jobs restored from a previous visit are already settled; only newly queued images rise.
    if (!seen || !activeRef.current) return;
    holdEntering(ids.filter(id => !seen.has(id)));
  }, [roomJobs]);

  useEffect(() => {
    const receive = (event: Event) => {
      const message = (event as CustomEvent<FieldChatMessage>).detail;
      if (message.roomId === roomId) {
        merge([message], true);
        refresh.current();
      }
    };
    imageOutbox.receipts.addEventListener('sent', receive);
    return () => imageOutbox.receipts.removeEventListener('sent', receive);
  }, [imageOutbox.receipts, roomId]);

  useEffect(() => {
    if (!roomJobs.length) return;
    const awaiting = new Set(roomJobs.map(job => job.id));
    const visible = messages.filter(message => awaiting.has(message.id));
    if (visible.length) imageOutbox.acknowledge(roomId, visible);
  }, [roomJobs, messages, roomId, imageOutbox.acknowledge]);

  function restoreImageDraft(job: ChatImageJob) {
    if (editorDisabled || body.trim() || files.length || task || mark || !job.editable) return;
    setRestoredId(job.id);
    setComposer(job.draft?.composer ?? emptyComposer);
    setSelected(job.draft?.selected ?? []);
    setKind(job.draft?.kind ?? 'message');
    setTask(job.draft?.task ?? null);
    setMark(job.draft?.mark);
    setHdImages(Boolean(job.input.hdImages));
    setFiles([...(job.input.files ?? [])]);
    setError('');
    input.current?.focus();
  }

  function refreshMentionOptions() {
    if (optionsLoading.current || Date.now() - optionsCheckedAt.current < 30_000) return;
    optionsLoading.current = true;
    setMentionError('');
    const current = session.current;
    void Promise.allSettled([
      loadFieldChatRoomMembers(client, scope, current?.signal),
      loadFieldChatRoomHalls(client, scope, current?.signal),
    ]).then(([roster, eligibleHalls]) => {
      if (current?.signal.aborted) return;
      if (roster.status === 'fulfilled') setMentions(roster.value.filter(member => member.userId !== userId));
      if (eligibleHalls.status === 'fulfilled') setHalls(eligibleHalls.value);
      if (roster.status === 'fulfilled' && eligibleHalls.status === 'fulfilled') optionsCheckedAt.current = Date.now();
      else setMentionError(tRef.current('chatMentionLoadError'));
    }).finally(() => { optionsLoading.current = false; });
  }
  function findQuery(text: string, cursor: number) {
    const next = findComposerQuery(text, cursor, true);
    setBoothIndex(-1);
    setBoothLimit(boothChoiceStep);
    setQuery(next);
    if (next?.kind === 'mention') refreshMentionOptions();
  }
  function editBody(event: ChangeEvent<HTMLTextAreaElement>) {
    const { value, selectionStart } = event.currentTarget;
    if (inlineDraftMark && !findFieldChatMentions(value, selected.filter(item =>
      item.kind === 'hall' && item.id === mark?.hallId).map(item => item.label)).length) setMark(undefined);
    setComposer(previous => ({ text: value, picks: editFieldChatBoothPicks(previous.picks, previous.text, value) }));
    findQuery(value, selectionStart);
  }
  function replaceText(start: number, end: number, inserted: string, booth?: FieldChatBooth) {
    setComposer(previous => {
      const picks = rebaseFieldChatBoothPicks(previous.picks, start, end, inserted.length);
      return { text: previous.text.slice(0, start) + inserted + previous.text.slice(end),
        picks: booth ? [...picks, { start, end: start + booth.code.length, booth }] : picks };
    });
  }
  function insertBooth(booth: FieldChatBooth) {
    if (query?.kind !== 'booth' || editorDisabled) return;
    const suffix = body.slice(query.end);
    const inserted = booth.code + (/^[\s，。！？；、,.!?;:]/u.test(suffix) ? '' : ' ');
    replaceText(query.start, query.end, inserted, booth);
    setQuery(undefined);
    setBoothIndex(-1);
    const cursor = query.start + inserted.length;
    requestAnimationFrame(() => { input.current?.focus({ preventScroll: true }); input.current?.setSelectionRange(cursor, cursor); });
  }
  function composeKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Safari can report isComposing=false on the Enter that confirms a candidate.
    if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229) {
      if (event.key === 'Enter') ignoreImeBreakUntil.current = performance.now() + 50;
      return;
    }
    if (event.key === 'Escape') {
      setQuery(undefined);
      setBoothIndex(-1);
    }
    if (query && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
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
    if (event.key !== 'Enter' || event.defaultPrevented) return;
    event.preventDefault();
    if (event.repeat || performance.now() < ignoreImeBreakUntil.current) return;
    if (chooseBoothFromKeyboard.current()) {
      ignoreImeBreakUntil.current = performance.now() + 120;
      ignoreCandidateSubmitUntil.current = performance.now() + 120;
      return;
    }
    ignoreImeBreakUntil.current = performance.now() + 120;
    submitDraft(false);
  }
  function addAt() {
    const editor = input.current;
    const start = Math.max(0, Math.min(body.length, editor?.selectionStart ?? body.length));
    const end = Math.max(start, Math.min(body.length, editor?.selectionEnd ?? start));
    // A second tap right after a standalone @ upgrades it to @@ for booths.
    const { nextText, cursor, inserted } = computeAtButtonInsertion(body, start, end, true);
    replaceText(start, end, inserted);
    findQuery(nextText, cursor);
    requestAnimationFrame(() => { input.current?.focus({ preventScroll: true }); input.current?.setSelectionRange(cursor, cursor); });
  }
  function writeMention(value: Mention, start: number, end: number, focus: boolean) {
    const editor = input.current;
    if (!editor || editorDisabled || composing.current) return false;
    const separator = start > 0 && !/\s/u.test(body[start - 1]) ? ' ' : '';
    const inserted = `${separator}@${value.label} `;
    if (body.length - (end - start) + inserted.length > editor.maxLength) return false;
    flushSync(() => {
      replaceText(start, end, inserted);
      setSelected(current => [...current.filter(item => item.id !== value.id || item.kind !== value.kind), value]);
      setQuery(undefined);
    });
    const cursor = start + inserted.length;
    if (focus) editor.focus({ preventScroll: true });
    editor.setSelectionRange(cursor, cursor);
    return true;
  }
  function insertMention(value: Mention) {
    if (query?.kind === 'mention') writeMention(value, query.start, query.end, true);
  }
  function mentionAuthor(message: FieldChatMessage, focus: boolean) {
    const editor = input.current;
    if (!editor || editorDisabled || composing.current || message.authorKind === 'customer_portal' || !message.authorId) return false;
    const label = mentions.find(member => member.userId === message.authorId)?.displayName ?? message.authorName;
    const maxLength = editor.maxLength > 0 ? editor.maxLength : 3000;
    const appended = appendChatMentionToEnd({ body, label, maxLength });
    if (!appended) return false;
    const value: Mention = { kind: 'user', id: message.authorId, label };
    flushSync(() => {
      setComposer(previous => ({ text: previous.text + appended.inserted, picks: previous.picks }));
      setSelected(current => [...current.filter(item => item.id !== value.id || item.kind !== value.kind), value]);
      setQuery(undefined);
    });
    if (focus) editor.focus({ preventScroll: true });
    editor.setSelectionRange(appended.caret, appended.caret);
    return true;
  }
  // Picked, pasted or composer-dropped images join the draft's staged files.
  function attachFiles(picked: readonly File[], meta?: UnifiedComposerAttachMeta) {
    if (!picked.length || editorDisabled) return;
    const next = [...files, ...picked];
    if (next.length > 3) { setError(t('chatMaxImagesError')); return; }
    try { next.forEach(checkFieldChatImageInput); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t('chatReadImageError')); return; }
    setError('');
    // An explicit 高清原图 pick turns HD on; a plain album pick into an empty draft clears a stale toggle.
    if (meta?.hd === true) setHdImages(true);
    else if (meta?.hd === false && files.length === 0) setHdImages(false);
    setFiles(next);
  }

  function canDropImage(event: DragEvent<HTMLElement>) {
    return active && !editorDisabled && !requestSending.current &&
      !(event.target instanceof Element && event.target.closest('dialog'));
  }

  function overComposer(event: DragEvent<HTMLElement>) {
    return event.target instanceof Node && Boolean(composeRef.current?.contains(event.target));
  }

  function dragImage(event: DragEvent<HTMLElement>) {
    if (!isFieldChatFileDrag(event.dataTransfer)) return;
    if (overComposer(event)) {
      // The composer stages the images it accepts; the send-on-drop overlay stays off above it.
      if (!event.isDefaultPrevented()) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'none';
      }
      if (imageDragActive.current) resetImageDrag();
      return;
    }
    event.preventDefault();
    const canDrop = canDropImage(event);
    event.dataTransfer.dropEffect = canDrop ? 'copy' : 'none';
    if (!canDrop) { resetImageDrag(); return; }
    window.clearTimeout(dragLeaveTimer.current);
    dragLeaveTimer.current = undefined;
    imageDragActive.current = true;
    setDraggingImage(true);
  }

  function leaveImageDrag(event: DragEvent<HTMLElement>) {
    if (!imageDragActive.current) return;
    if (event.relatedTarget instanceof Node) {
      if (!event.currentTarget.contains(event.relatedTarget)) resetImageDrag();
      return;
    }
    const { clientX, clientY } = event;
    if (clientX !== 0 || clientY !== 0) {
      const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
      if (clientX < left || clientX >= right || clientY < top || clientY >= bottom) resetImageDrag();
      return;
    }
    // Some WebKit dragleave events omit both the related target and coordinates.
    // A subsequent dragenter or dragover cancels this fallback.
    window.clearTimeout(dragLeaveTimer.current);
    dragLeaveTimer.current = window.setTimeout(resetImageDrag, 100);
  }

  function dropImage(event: DragEvent<HTMLElement>) {
    resetImageDrag();
    if (!isFieldChatFileDrag(event.dataTransfer)) return;
    if (overComposer(event)) {
      // Staged by the composer; otherwise its tray was full or editing is blocked.
      if (event.isDefaultPrevented()) return;
      event.preventDefault();
      if (canDropImage(event) && files.length >= 3) setError(t('chatMaxImagesError'));
      return;
    }
    event.preventDefault();
    if (!canDropImage(event)) return;
    if (composing.current) { setError(t('chatComposingDropError')); return; }
    try {
      const droppedImages = readFieldChatDroppedImages(event.dataTransfer);
      void executeSend({ source: 'drop', input: { ...scope, operationId: operationId(), body: '', files: droppedImages } });
    } catch (cause) { setError(cause instanceof Error ? cause.message : t('chatReadImageTempError')); }
  }

  async function loadOlder() {
    if (loadingOlder || !visibleMessages[0]) return;
    setLoadingOlder(true);
    const current = session.current;
    try {
      const rows = await loadFieldChat(client, scope, { before: visibleMessages[0].sequence }, current?.signal);
      if (current?.signal.aborted || currentArchive.current !== archive) return;
      const log = transcript.current;
      if (log && rows.length) restoreScroll.current = log.scrollHeight - log.scrollTop;
      if (archive) setArchive(value => value && { messages: mergeFieldChatMessages(value.messages, rows), older: rows.length === 50 });
      else {
        setOlder(rows.length === 50);
        merge(rows);
      }
    } catch (cause) {
      if (!current?.signal.aborted) setError(cause instanceof Error ? cause.message : tRef.current('chatLoadOlderError'));
    } finally {
      if (!current?.signal.aborted) setLoadingOlder(false);
    }
  }

  // `fromSendButton` marks an explicit tap on the send button (UnifiedChatComposer `onSend`).
  // Keyboard sends right after Enter picked an @ / @@ candidate stay ignored for a short window.
  function submitDraft(fromSendButton: boolean) {
    if (!fromSendButton && performance.now() < ignoreCandidateSubmitUntil.current) return;
    if (!active || requestSending.current || status === 'denied') return;
    if (pending) { void executeSend(pending); return; }
    const targets = selected.filter(item => activeMentionRanges.some(range => range.label === item.label));
    const storedBody = serializeFieldChatBoothBody(body, composer.picks);
    if (storedBody.trim().length > 3000) {
      setError(t('chatBoothRefTooLongError'));
      return;
    }
    if (!storedBody.trim() && !task && !mark && !files.length) return;
    const hallIds = targets.filter(item => item.kind === 'hall').map(item => item.id);
    const markTargets: NonNullable<FieldChatSend['markTargets']>[number][] = mark ? [mark] : [];
    for (const hallId of hallIds) {
      if (mark?.hallId === hallId && mark.boothId === null) continue;
      const maps = markHalls.filter(hall => hall.id === hallId);
      const dayMaps = maps.filter(hall => hall.eventDay === (boothRoomDay === undefined ? eventDay : boothRoomDay));
      const match = dayMaps.find(hall => hall.mapId === preferredBoothMapId) ?? dayMaps[0]
        ?? (boothRoomDay === undefined && maps.length === 1 ? maps[0] : undefined);
      if (match) markTargets.push({ mapId: match.mapId, boothId: null });
    }
    for (const { booth } of composer.picks) {
      if (booth.mapId && booth.boothId && (boothRoomDay === undefined || booth.eventDay === boothRoomDay) &&
        storedBody.includes(serializeFieldChatBoothReference(booth))) {
        markTargets.push({ mapId: booth.mapId, boothId: booth.boothId });
      }
    }
    void executeSend({ source: 'composer', input: {
      ...scope, operationId: operationId(), body: storedBody, kind, files, hdImages: hdImages || undefined, taskId: task?.id, referenceKind: task?.referenceKind, markTargets,
      mentionUsers: targets.filter(item => item.kind === 'user').map(item => item.id),
      mentionAll: targets.some(item => item.kind === 'all'),
      mentionHallIds: hallIds,
    } }, {
      kind,
      taskLabel: task?.label,
      boothMark: attachmentMark && attachmentMark.boothId !== null ? attachmentMark : undefined,
      mentionLabels: targets.filter(item => item.kind !== 'hall').map(item => item.label),
      draft: { composer, selected, kind, task, mark },
    });
  }
  submitDraftRef.current = submitDraft;

  function startOptimisticSend(attempt: PendingChatSend, display: OptimisticChatDisplay) {
    const id = attempt.input.operationId;
    if (optimisticPayloads.current.has(id)) return;
    optimisticPayloads.current.set(id, { ...display, attempt });
    const entry = createOptimisticSendEntry({
      operationId: id, roomOrTaskKey: roomId, body: fieldChatBoothPlainText(attempt.input.body),
      createdAt: new Date().toISOString(), imageCount: 0,
    });
    setOptimisticEntries(current => [...current.filter(item => item.operationId !== id), entry]);
    holdEntering([id]);
    // The composer clears at once; the row carries the send from here.
    setQuery(undefined);
    finishSend(attempt.source);
    setArchive(undefined);
    setHighlightedMessage(undefined);
    if (!touchingTranscript.current) followEnd.current = true;
    dispatchOptimisticSend(id);
  }

  function dispatchOptimisticSend(id: string) {
    if (optimisticInFlight.current.has(id)) return;
    optimisticInFlight.current.add(id);
    // One request at a time keeps server order equal to submission order.
    sendQueue.current = sendQueue.current.then(() => deliverOptimisticSend(id)).catch(() => {});
  }

  function applyChatDraft(draft: ChatDraftSnapshot) {
    setComposer(draft.composer);
    setSelected(draft.selected);
    setKind(draft.kind);
    setTask(draft.task);
    setMark(draft.mark);
  }

  async function deliverOptimisticSend(id: string) {
    const payload = optimisticPayloads.current.get(id);
    const current = session.current;
    // Per-operation request: leaving the room aborts it through the session, and a read that confirms
    // the operation aborts it too, so a stalled response never holds the queue to the deadline.
    const request = new AbortController();
    const cancel = () => request.abort(current?.signal.reason);
    let confirmedBySync = false;
    try {
      if (!payload) {
        // Confirmed or discarded while it waited in the queue.
        setOptimisticEntries(entries => entries.filter(entry => entry.operationId !== id));
        return;
      }
      if (latestMessages.current.some(message => message.id === id)) {
        // A read confirmed it while it waited in the queue.
        optimisticPayloads.current.delete(id);
        setOptimisticEntries(entries => reconcileOptimisticSendEntries(entries, new Set([id])));
        return;
      }
      if (!current || current.signal.aborted) throw new Error(tRef.current('chatUnconfirmedSend'));
      current.signal.addEventListener('abort', cancel, { once: true });
      confirmWaiters.current.set(id, () => { confirmedBySync = true; request.abort(); });
      // The deadline helper races the request against `request.signal`, so a confirmation settles this await at once.
      const message = await withFieldRequestDeadline(request.signal,
        signal => sendFieldChatMessage(client, payload.attempt.input, signal), sendDeadlineMs);
      confirmWaiters.current.delete(id);
      merge([message], true);
      optimisticPayloads.current.delete(id);
      setOptimisticEntries(entries => reconcileOptimisticSendEntries(entries, new Set([id, message.id])));
      refresh.current();
    } catch (cause) {
      // Confirmed by a read (or the room was denied) while the request was open: the late abort or error is moot.
      if (confirmedBySync || !optimisticPayloads.current.has(id) || latestMessages.current.some(message => message.id === id)) return;
      const aborted = !current || current.signal.aborted;
      if (!aborted && cause instanceof FieldChatError && cause.rejected) {
        // The server refused this payload; replaying the same operation cannot succeed.
        optionsCheckedAt.current = 0;
        const reason = cause.message;
        const draft = payload?.draft;
        if (draft && composerIdle.current) {
          optimisticPayloads.current.delete(id);
          setOptimisticEntries(entries => entries.filter(entry => entry.operationId !== id));
          applyChatDraft(draft);
          setError(reason);
        } else {
          // Newer typing owns the composer. Keep the refused draft as a failed row the user can restore later.
          if (payload) payload.rejected = true;
          setOptimisticEntries(entries => markOptimisticSendFailed(entries, id, reason));
        }
      } else {
        setOptimisticEntries(entries => markOptimisticSendFailed(entries, id,
          !aborted && cause instanceof Error && cause.message ? cause.message : tRef.current('chatUnconfirmedSend')));
      }
      if (!aborted) refresh.current();
    } finally {
      confirmWaiters.current.delete(id);
      current?.signal.removeEventListener('abort', cancel);
      optimisticInFlight.current.delete(id);
    }
  }

  function retryOptimisticSend(id: string) {
    const payload = optimisticPayloads.current.get(id);
    // A refused payload fails the same way again; it can only be restored and edited.
    if (optimisticInFlight.current.has(id) || !payload || payload.rejected) return;
    setOptimisticEntries(entries => markOptimisticSendRetrying(entries, id));
    dispatchOptimisticSend(id);
  }

  function restoreRejectedSend(id: string) {
    const payload = optimisticPayloads.current.get(id);
    if (optimisticInFlight.current.has(id) || !payload?.rejected || !payload.draft || editorDisabled || !composerIdle.current) return;
    const reason = latestOptimistic.current.find(entry => entry.operationId === id)?.errorMessage;
    optimisticPayloads.current.delete(id);
    setOptimisticEntries(entries => entries.filter(entry => entry.operationId !== id));
    applyChatDraft(payload.draft);
    setQuery(undefined);
    // The refusal reason stays beside the restored draft so the user knows what to change.
    setError(reason ?? '');
    input.current?.focus({ preventScroll: true });
  }

  function discardOptimisticSend(id: string) {
    if (optimisticInFlight.current.has(id)) return;
    optimisticPayloads.current.delete(id);
    setOptimisticEntries(entries => entries.filter(entry => entry.operationId !== id));
  }

  async function executeSend(attempt: PendingChatSend, display?: OptimisticChatDisplay) {
    if (attempt.input.files?.length || (restoredId && attempt.source === 'composer')) {
      const fromComposer = attempt.source === 'composer';
      const current = session.current;
      requestSending.current = true;
      if (fromComposer) setStagingImages(true);
      try {
        await imageOutbox.enqueue(attempt.input, fromComposer ? { composer, selected, kind, task, mark } : undefined,
          fromComposer ? restoredId : undefined, eventDay);
        if (!current?.signal.aborted) {
          if (fromComposer) { setRestoredId(undefined); setQuery(undefined); }
          finishSend(attempt.source);
          setArchive(undefined);
          setHighlightedMessage(undefined);
          if (!touchingTranscript.current) followEnd.current = true;
        }
      } catch (cause) {
        if (!current?.signal.aborted) {
          // If local storage is unavailable, a dropped file stays retryable in this room.
          if (!fromComposer) setPending(attempt);
          setError(cause instanceof Error ? cause.message : tRef.current('chatSaveImageDraftError'));
        }
      } finally {
        requestSending.current = false;
        if (!current?.signal.aborted && fromComposer) setStagingImages(false);
      }
      return;
    }
    // Text sends never block the composer: the optimistic row owns retry from here.
    startOptimisticSend(attempt, display ?? { kind: attempt.input.kind ?? 'message', mentionLabels: [] });
  }

  const options = useMemo<Mention[]>(() => {
    const labelCounts = new Map<string, number>([[allMembers.label, 1]]);
    for (const name of [...halls.map(hall => hall.name), ...mentions.map(member => member.displayName)]) {
      labelCounts.set(name, (labelCounts.get(name) ?? 0) + 1);
    }
    return [allMembers, ...halls.map(hall => ({
      kind: 'hall' as const, id: hall.id, venueName: hall.venueName,
      label: labelCounts.get(hall.name) === 1 ? hall.name : `${hall.name}（${hall.venueName}）`,
    })), ...mentions.map(member => ({ kind: 'user' as const, id: member.userId, label: member.displayName }))];
  }, [allMembers, halls, mentions]);
  const search = query?.kind === 'mention' ? query.text.toLowerCase() : undefined;
  const matching = search === undefined ? [] : options.filter(item => item.label.toLowerCase().includes(search) ||
    item.venueName?.toLowerCase().includes(search) || (item.kind === 'all' && 'all'.startsWith(search)));
  chooseBoothFromKeyboard.current = () => {
    if (!query || editorDisabled) return false;
    if (query.kind === 'mention') {
      const target = matching[boothIndex];
      if (!target) return false;
      insertMention(target);
      return true;
    }
    const booth = boothChoices[boothIndex] ?? resolveFieldChatBooth(boothLookup, query.text, { eventDay: boothRoomDay });
    if (!booth) return false;
    insertBooth(booth);
    return true;
  };
  const activeOptionId = query && ((query.kind === 'booth' && boothChoices[boothIndex]) || (query.kind === 'mention' && matching[boothIndex]))
    ? `${boothListId}-${boothIndex}` : undefined;
  const canSend = Boolean(pending || body.trim() || task || mark || files.length) && status !== 'denied';
  const pendingImages = files.map((file, index): UnifiedComposerPendingImage => ({
    // Stable per-File ids keep thumbnails from re-popping when an earlier image is removed.
    id: files.indexOf(file) === index ? stagedFileKey(file) : `${stagedFileKey(file)}:${index}`,
    previewUrl: filePreviews.get(file),
    label: file.name || t('chatImageLabel', { index: index + 1 }),
    state: stagingImages ? 'uploading' : 'ready',
    hd: hdImages,
    onRemove: () => {
      if (editorDisabled) return;
      setFiles(current => current.filter((_, i) => i !== index));
    },
  }));
  const mentionAuthorRef = useRef(mentionAuthor);
  mentionAuthorRef.current = mentionAuthor;
  const resolveBoothRef = useRef(resolveBoothReference);
  resolveBoothRef.current = resolveBoothReference;
  const onMarkOpenRef = useRef(onMarkOpen);
  onMarkOpenRef.current = onMarkOpen;
  const onBoothOpenRef = useRef(onBoothOpen);
  onBoothOpenRef.current = onBoothOpen;
  const onTaskOpenRef = useRef(onTaskOpen);
  onTaskOpenRef.current = onTaskOpen;
  const taskHrefRef = useRef(taskHref);
  taskHrefRef.current = taskHref;
  const hasMarkOpen = Boolean(onMarkOpen);
  const hasBoothOpen = Boolean(onBoothOpen);
  const jumpId = jump?.id;
  const messageNow = useFieldMessageJstNow();
  // A row confirmed by a read renders from `messages` in the same commit, before the reconcile effect runs.
  const pendingRows: OptimisticSendEntry[] = archive ? [] : optimisticEntries.filter(entry => !messageIds.has(entry.operationId));
  const trailingOwnSend = pendingRows.length > 0;
  const ownAuthorName = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index];
      if (message.authorKind !== 'customer_portal' && message.authorId === userId) return message.authorName;
    }
    return t('chatOwnSelfName');
  }, [messages, userId, t]);

  const renderedMessages = useMemo(() => visibleMessages.map((message, index) => {
    const isCustomer = message.authorKind === 'customer_portal';
    const isOwn = !isCustomer && message.authorId === userId;
    // Trailing optimistic sends continue the own group, so the avatar moves to the newest of them.
    const showAvatar = endsAuthorGroup(visibleMessages, index) &&
      !(trailingOwnSend && isOwn && index === visibleMessages.length - 1);
    const entering = enteringIds.has(message.id);
    const attachmentBooth = message.referenceKind === 'booth' && message.taskId ? resolveBoothRef.current?.(message.taskId) : undefined;
    const marks = message.marks ?? (message.mark ? [message.mark] : []);
    const messageHalls = fieldChatHallContent(message, venueByHall);
    const bodyPieces = messageHalls.pieces.flatMap<FieldChatBoothToken | typeof messageHalls.pieces[number]>(piece =>
      piece.kind === 'hall' ? [piece] : splitFieldChatBoothText(piece.text, boothLookup, { eventDay: boothRoomDay }));
    const shownInline = new Set<FieldMarkTarget>();
    const markOpenHandler = hasMarkOpen ? (target: FieldMarkTarget) => onMarkOpenRef.current?.(target) : undefined;
    const boothOpenHandler = hasBoothOpen ? (booth: FieldChatBooth, gesture: FieldGesture, target?: HTMLElement) => onBoothOpenRef.current?.(booth, gesture, target) : undefined;
    const bodyContent = bodyPieces.map((piece, part) => {
      if (piece.kind === 'hall') return <ChatHallLink key={part} {...piece.reference} onOpen={markOpenHandler} />;
      if (piece.kind !== 'booth') return piece.text;
      const target = piece.booth.boothId && marks.find(mark => mark.mapId === piece.booth.mapId && mark.boothId === piece.booth.boothId);
      if (boothOpenHandler) {
        const openMarkedBooth = target && markOpenHandler ? () => markOpenHandler(target) : undefined;
        if (target && openMarkedBooth) shownInline.add(target);
        return <ChatBoothLink key={part} booth={piece.booth} text={displayCode(piece.text)} onOpen={boothOpenHandler} onMarkOpen={openMarkedBooth} />;
      }
      if (target && markOpenHandler) {
        shownInline.add(target);
        return <button key={part} type="button" className="field-chat-booth-link" data-status={piece.booth.status}
          onClick={() => markOpenHandler(target)}>{displayCode(piece.text)}</button>;
      }
      return displayCode(piece.text);
    });
    const authorAvatarUrl = !isCustomer && message.authorId ? avatarUrls.get(message.authorId) : undefined;
    const openAuthorProfile = !isCustomer && message.authorId
      ? () => setProfileTarget({
        userId: message.authorId as string,
        displayName: message.authorName,
        avatarUrl: authorAvatarUrl,
        teamId,
        eventId,
      })
      : undefined;
    const previousMessage = visibleMessages[index - 1];
    const isContinuation = Boolean(previousMessage && fieldChatAuthorGroupKey(previousMessage) === fieldChatAuthorGroupKey(message));
    const timeLabel = formatFieldMessageTime(message.createdAt, messageNow);
    // Back-to-back messages in the same minute stack without repeating the author line.
    const sameMinuteContinuation = isContinuation && Boolean(timeLabel) &&
      Math.abs(Date.parse(message.createdAt) - Date.parse(previousMessage.createdAt)) < 60_000 &&
      formatFieldMessageTime(previousMessage.createdAt, messageNow) === timeLabel;
    return <article key={message.id}
      className={`field-chat-message${isOwn ? ' own' : ''}${message.kind === 'rescue' ? ' rescue' : ''}${entering ? ' field-chat-message--enter' : ''}`}
      data-enter={entering || undefined}
      data-author-kind={isCustomer ? 'customer_portal' : undefined}
      data-chat-message-id={message.id} data-chat-highlighted={highlightedMessage === message.id || undefined}
      tabIndex={highlightedMessage === message.id || jumpId === message.id ? -1 : undefined}
      data-continuation={isContinuation || undefined} data-compact-meta={sameMinuteContinuation || undefined}>
      {showAvatar ? <FieldChatAvatar url={authorAvatarUrl} authorName={message.authorName}
        onOpenProfile={openAuthorProfile}
        onMention={!editorDisabled && !isCustomer && !isOwn && message.authorId ? focus => mentionAuthorRef.current(message, focus) : undefined}
        onMentionRelease={() => {
          const editor = input.current;
          if (!editor) return;
          editor.focus({ preventScroll: true });
          const end = editor.value.length;
          editor.setSelectionRange(end, end);
        }} />
        : <span className="field-chat-avatar-space" aria-hidden="true" />}
      <FieldMessageBubble author={message.authorName}
        authorBadge={isCustomer ? <span className="field-chat-customer-badge" aria-label={t('chatCustomerBadgeAria')}>{t('chatCustomerBadgeText')}</span> : undefined}
        onAuthorClick={openAuthorProfile} hideMeta={sameMinuteContinuation}
        dateTime={message.createdAt} timeLabel={timeLabel}>
        {message.kind === 'rescue' && <strong className="field-chat-rescue"><TriangleAlert size={17} />{t('chatRescueRequest')}</strong>}
        {marks.filter(mark => mark.boothId !== null && !shownInline.has(mark)).map(mark => {
          const key = `${mark.mapId}/${mark.boothId ?? ''}`;
          const label = <><MapPin size={16} aria-hidden="true" />{markBadge(mark)}</>;
          return markOpenHandler
            ? <button key={key} type="button" className="field-chat-task field-chat-mark"
              onClick={() => markOpenHandler(mark)}>{label}</button>
            : <span key={key} className="field-chat-task">{label}</span>;
        })}
        {messageHalls.tags.length > 0 && <div className="field-chat-tags">{messageHalls.tags.map((label, tagIndex) => <span key={`${tagIndex}:${label}`}>@{label}</span>)}</div>}
        {(message.body || messageHalls.leading.length > 0) && <p>{messageHalls.leading.map((ref, refIndex) => <span key={ref.target?.mapId ?? ref.label}>
          <ChatHallLink {...ref} onOpen={markOpenHandler} />{(refIndex + 1 < messageHalls.leading.length || message.body) && ' '}
        </span>)}{bodyContent}</p>}
        {attachmentBooth && boothOpenHandler && <ChatBoothLink attachment booth={attachmentBooth}
          text={taskBadge(message.taskLabel ?? attachmentBooth.code)} onOpen={boothOpenHandler} />}
        {message.taskId && !(attachmentBooth && boothOpenHandler) && <a href={taskHrefRef.current?.(message.taskId, message.referenceKind)} className="field-chat-task" onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onTaskOpenRef.current(message.taskId!, message.referenceKind);
        }}><Link2 size={16} />{message.taskLabel ? taskBadge(message.taskLabel) : (message.referenceKind === 'booth' ? t('chatOpenBooth') : t('chatOpenTask'))}</a>}
        {message.taskRestricted && <span className="field-chat-task"><Link2 size={16} />{t('chatTaskRestricted')}</span>}
        {message.images.length > 0 && <FieldAttachmentGallery paths={message.images} label={t('chatImageAttachmentLabel')}
          active={active} loadImage={loadAttachment} />}
      </FieldMessageBubble>
    </article>;
  }), [visibleMessages, displayCode, taskBadge, markBadge, venueByHall, boothLookup, boothRoomDay, hasMarkOpen, hasBoothOpen, userId, teamId, eventId, highlightedMessage, jumpId, avatarUrls, editorDisabled, active, loadAttachment, messageNow, trailingOwnSend, enteringIds, t]);

  // Optimistic rows share the message array and key (key === operation id === server id), so React keeps
  // the same node when the server row replaces one: the bubble eases from muted to confirmed in place.
  const lastVisible = visibleMessages.at(-1);
  const optimisticRows = pendingRows.map((entry, index) => {
    const payload = optimisticPayloads.current.get(entry.operationId);
    const previousAt = index > 0 ? pendingRows[index - 1].createdAt
      : lastVisible && lastVisible.authorKind !== 'customer_portal' && lastVisible.authorId === userId ? lastVisible.createdAt : undefined;
    const sendTimeLabel = formatFieldMessageTime(entry.createdAt, messageNow);
    const compactMeta = previousAt !== undefined && Boolean(sendTimeLabel) &&
      Math.abs(Date.parse(entry.createdAt) - Date.parse(previousAt)) < 60_000 &&
      formatFieldMessageTime(previousAt, messageNow) === sendTimeLabel;
    const entering = enteringIds.has(entry.operationId);
    const failed = entry.status === 'failed';
    return <article key={entry.operationId}
      className={`field-chat-message own${payload?.kind === 'rescue' ? ' rescue' : ''}${entering ? ' field-chat-message--enter' : ''}`}
      data-chat-message-id={entry.operationId} data-send-state={entry.status} data-enter={entering || undefined}
      data-continuation={previousAt !== undefined || undefined} data-compact-meta={compactMeta || undefined}>
      {index === pendingRows.length - 1
        ? <FieldChatAvatar url={avatarUrls.get(userId)} authorName={ownAuthorName} />
        : <span className="field-chat-avatar-space" aria-hidden="true" />}
      <FieldMessageBubble author={ownAuthorName} hideMeta={compactMeta} dateTime={entry.createdAt} timeLabel={sendTimeLabel}>
        {payload?.kind === 'rescue' && <strong className="field-chat-rescue"><TriangleAlert size={17} />{t('chatRescueRequest')}</strong>}
        {payload?.boothMark && <span className="field-chat-task field-chat-mark"><MapPin size={16} aria-hidden="true" />{markBadge(payload.boothMark)}</span>}
        {payload && payload.mentionLabels.length > 0 && <div className="field-chat-tags">
          {payload.mentionLabels.map((label, tagIndex) => <span key={`${tagIndex}:${label}`}>@{label}</span>)}</div>}
        {entry.body && <p>{splitFieldChatBoothText(entry.body, boothLookup, { eventDay: boothRoomDay })
          .map(piece => piece.kind === 'booth' ? displayCode(piece.text) : piece.text)}</p>}
        {payload?.taskLabel && <span className="field-chat-task"><Link2 size={16} aria-hidden="true" />{taskBadge(payload.taskLabel)}</span>}
        {failed && <div className="field-chat-send-failure">
          <span role="alert">{entry.errorMessage || unconfirmedSendText}</span>
          <span className="field-chat-send-actions">
            {payload?.rejected
              // A refused payload cannot be replayed; it goes back to the composer for editing instead.
              ? payload.draft && <button type="button" className="field-chat-send-retry" disabled={editorDisabled || !composerIdleNow}
                title={composerIdleNow ? t('chatRestoreToComposerTitle') : restoreBlockedText}
                onClick={() => restoreRejectedSend(entry.operationId)}>{t('chatRestoreBtn')}</button>
              : <button type="button" className="field-chat-send-retry" onClick={() => retryOptimisticSend(entry.operationId)}>
                <RefreshCw size={13} aria-hidden="true" />{retryLabel}</button>}
            <button type="button" className="field-chat-send-dismiss" onClick={() => discardOptimisticSend(entry.operationId)}>{t('chatDiscardBtn')}</button>
          </span>
          {payload?.rejected && payload.draft && !composerIdleNow && <small className="field-chat-send-hint">{restoreBlockedText}</small>}
        </div>}
      </FieldMessageBubble>
      <span className="field-chat-send-status" data-send-state={entry.status}>
        {failed ? <TriangleAlert size={15} aria-hidden="true" /> : <span className="field-chat-send-spinner" aria-hidden="true" />}
        <span className="field-chat-sr-only">{failed ? t('chatSendFailedSr') : t('chatSendingSr')}</span>
      </span>
    </article>;
  });
  const transcriptRows = optimisticRows.length ? [...renderedMessages, ...optimisticRows] : renderedMessages;
  const queuedJobs = roomJobs.filter(job => job.id !== restoredId && !messageIds.has(job.id));

  return <section ref={chatPanel} className="field-chat" hidden={!active} aria-label={t('chatSectionAria')} data-field-park-nav="" data-no-swipe
    onDragEnter={dragImage} onDragOver={dragImage} onDrop={dropImage} onDragLeave={leaveImageDrag}>
    {active && draggingImage && !editorDisabled && <div className="field-chat-image-drop" aria-hidden="true"><span>{t('chatDropToSendImage')}</span></div>}
    <header className="field-chat-heading" data-status={status}
      data-quiet={status === 'connected' && !archive ? 'true' : undefined}>
      <h2>{t('chatSectionAria')}</h2>
      <span role="status">{status === 'loading' ? t('chatStatusLoading') : status === 'connected' ? t('chatStatusConnected') :
        status === 'refreshing' ? t('chatStatusRefreshing') : status === 'denied' ? t('chatStatusDenied') : t('chatStatusReconnecting')}</span>
      {(status === 'offline' || status === 'refreshing') && <button type="button" className="text-button" onClick={() => refresh.current(true)}>{t('chatRefreshBtn')}</button>}
      {archive && <button type="button" className="text-button" onClick={() => {
        followEnd.current = true;
        setArchive(undefined);
        setHighlightedMessage(undefined);
      }}>{t('chatBackToLatestBtn')}</button>}
    </header>
    <div className="field-chat-transcript" ref={transcript} role="log" aria-live="off"
      onTouchStart={() => { touchingTranscript.current = true; }}
      onTouchEnd={event => {
        touchingTranscript.current = event.touches.length > 0;
        if (!touchingTranscript.current) followEnd.current = fieldChatAtEnd(event.currentTarget);
      }}
      onTouchCancel={event => {
        touchingTranscript.current = false;
        followEnd.current = fieldChatAtEnd(event.currentTarget);
      }}
      onWheel={event => { if (event.deltaY < 0) followEnd.current = false; }}
      onScroll={event => {
        const log = event.currentTarget;
        // Hidden tabs report zero-sized logs; resize-induced scroll events before
        // ResizeObserver adjusts scrollTop must not falsely cancel followEnd.
        if (!active || log.clientHeight <= 0) return;
        if (log.clientHeight !== lastTranscriptHeight.current) {
          lastTranscriptHeight.current = log.clientHeight;
          if (followEnd.current && !touchingTranscript.current && restoreScroll.current === null) {
            const target = Math.max(0, log.scrollHeight - log.clientHeight);
            if (Math.abs(log.scrollTop - target) > 1) log.scrollTop = target;
            return;
          }
        }
        followEnd.current = fieldChatAtEnd(log);
      }}>
      <div className="field-list-motion field-chat-message-list" data-list-content="chat">
      {unavailableMessageRoom && <div role="status">{t('chatUnavailableMarkRoom')}
        <button type="button" className="text-button" onClick={onRequestedMessageConsumed}>{t('chatCloseBtn')}</button></div>}
      {requestedMessage && jumpError && <div role="status">{jumpError}
        <button type="button" className="text-button" onClick={() => setJumpAttempt(value => value + 1)}>{retryLabel}</button>
        <button type="button" className="text-button" onClick={onRequestedMessageConsumed}>{t('chatCloseBtn')}</button></div>}
      {(archive?.older ?? older) && <button type="button" className="field-chat-older text-button" disabled={loadingOlder} onClick={() => void loadOlder()}>{loadingOlder ? t('chatStatusLoading') : t('chatLoadOlderBtn')}</button>}
      {!visibleMessages.length && !optimisticEntries.length && !queuedJobs.length && <p className="field-chat-empty">{status === 'loading' ? t('chatEmptyLoading') :
        status === 'denied' ? t('chatEmptyDenied') : status === 'offline' ? t('chatEmptyOffline') : t('chatEmptyNone')}</p>}
      {transcriptRows}
      {queuedJobs.map(job => {
        const failed = job.state === 'failed';
        const entering = enteringIds.has(job.id);
        // Same row geometry as an own message: avatar gutter right, card centre, send status left.
        return <article key={job.id} className={`field-chat-image-queued${entering ? ' field-chat-message--enter' : ''}`}
          data-send-state={failed ? 'failed' : 'sending'} data-enter={entering || undefined} aria-label={t('chatQueuedImageAria')}>
          <span className="field-chat-avatar-space" aria-hidden="true" />
          <div className="field-chat-image-queued-card">
            <div className="field-chat-image-queued-title"><ImagePlus size={16} aria-hidden="true" /><span>{job.draft?.composer.text || job.input.body || job.input.files?.map(file => file.name).join('、')}</span></div>
            <small role="status">{failed ? job.error : job.owner ? t('chatSendingImage') : t('chatWaitingImage')}</small>
            {failed && <div className="field-chat-image-recovery">
              <button type="button" onClick={() => void imageOutbox.change(job.id, 'retry').catch(cause => setError(cause.message))}>{t('chatRetrySendBtn')}</button>
              {job.editable && <button type="button" disabled={editorDisabled || !!(body.trim() || task || mark || files.length)} onClick={() => restoreImageDraft(job)}>{t('chatRestoreDraftBtn')}</button>}
              <button type="button" onClick={() => void imageOutbox.change(job.id, 'discard').catch(cause => setError(cause.message))}>{t('chatRemoveDraftBtn')}</button>
            </div>}
          </div>
          <span className="field-chat-send-status" data-send-state={failed ? 'failed' : 'sending'} aria-hidden="true">
            {failed ? <TriangleAlert size={15} /> : <span className="field-chat-send-spinner" />}
          </span>
        </article>;
      })}
      </div>
    </div>
    {canCompose && <UnifiedChatComposer
      className="field-chat-ucc" scene="expressive"
      formRef={composeRef} textareaRef={input}
      formDataAttrs={{ 'data-can-send': canSend || undefined }}
      value={body} onChange={(_, event) => editBody(event)}
      onSend={() => submitDraft(true)}
      placeholder={t('chatInputPlaceholder')} ariaLabel={t('chatInputAria')} maxLength={3000} maxTextareaHeight={112}
      disabled={pending !== undefined} readOnly={stagingImages}
      sending={stagingImages} canSendOverride={canSend && !stagingImages}
      sendLabel={pending ? t('chatRetrySendBtn') : t('chatSendBtn')}
      pendingImages={pendingImages} maxImages={3}
      onAttachFiles={attachFiles} attachMenuActions={chatAttachMenuActions} attachAccept={fieldChatImageInputTypes} attachLabel={t('chatAttachBtn')} attachDisabled={editorDisabled}
      onPasteCustom={event => {
        if (editorDisabled || files.length < 3) return;
        const pasted = extractClipboardImageFiles(event.clipboardData);
        if (!pasted.length) return;
        event.preventDefault();
        attachFiles(pasted);
      }}
      onMentionTrigger={addAt} mentionDisabled={editorDisabled} mentionLabel={t('chatMentionBtn')}
      keepFocusOnActions
      onKeyDown={composeKey}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => {
        composing.current = false;
        ignoreImeBreakUntil.current = performance.now() + 50;
      }}
      inputAriaProps={{
        'aria-autocomplete': 'list', 'aria-controls': query ? boothListId : undefined, 'aria-activedescendant': activeOptionId,
      }}
      trayExtra={files.length > 0
        ? <ImageHdToggle scene="expressive" pressed={hdImages} onPressedChange={setHdImages} disabled={editorDisabled} />
        : undefined}
      textareaOverlay={hasDraftRanges
        ? <div className="field-chat-draft-underline" ref={draftUnderline} aria-hidden="true">
          {draftRanges.map(({ start, end }, i) => <span key={start}>{body.slice(i ? draftRanges[i - 1].end : 0, start)}
            <u>{body.slice(start, end)}</u></span>)}{body.slice(draftRanges[draftRanges.length - 1].end)}{'\u{200b}'}
        </div>
        : undefined}
      popupSlot={<FieldComposerMentionPopup open={Boolean(active && query && !editorDisabled)} mode={query?.kind ?? 'mention'}
        anchorRef={composeRef} attachmentsRef={attachmentsRef} boothsEnabled
        mentionItems={matching.map(item => ({
          key: `${item.kind}:${item.id}`, label: item.label,
          hint: item.kind === 'hall' ? (item.venueName ? t('chatHallWithVenueHint', { venue: item.venueName }) : t('chatHallHint')) : undefined,
          onSelect: () => insertMention(item),
        }))}
        mentionError={mentionError} onRetryMentions={refreshMentionOptions}
        booths={boothChoices} displayBoothCode={displayCode} activeIndex={boothIndex} boothListId={boothListId} onPickBooth={insertBooth}
        hasMoreBooths={hasMoreBooths} onLoadMore={() => setBoothLimit(boothLimit + boothChoiceStep)}
        ignoreOutsideSelector=".field-chat-avatar" onRequestClose={() => setQuery(undefined)} />}
      topSlot={hasComposerChips ? <div ref={attachmentsRef} className="field-chat-attachments" aria-label={t('chatAttachmentsAria')}>
      {restoredId && <button type="button" className="field-chat-compose-chip"
        onClick={() => { finishSend('composer'); setRestoredId(undefined); }}>{t('chatReturnOrigDraft')}<X size={14} /></button>}
      {pending?.source === 'drop' && <button type="button" className="field-chat-compose-chip" onClick={() => { setPending(undefined); setError(''); }}>
        {t('chatDiscardDroppedImages')}<X size={14} /></button>}
      {error && <button type="button" className="field-chat-compose-error" title={error} onClick={() => setErrorOpen(true)}><TriangleAlert size={16} /><span role="alert">{error}</span></button>}
      {attachmentMark && <div className={attachmentMark.boothId === null ? 'field-chat-compose-hall' : 'field-chat-compose-chip'}>
        {attachmentMark.boothId === null ? <span className="field-chat-hall-link">{attachmentMark.hallName}</span>
          : <><MapPin size={16} aria-hidden="true" /><span>{markBadge(attachmentMark)}</span></>}
        <button type="button" className="field-icon-button" aria-label={t('chatRemoveMarkAria')} disabled={editorDisabled} onClick={() => setMark(undefined)}><X size={16} /></button>
      </div>}
      {kind === 'rescue' && <div className="field-chat-compose-chip"><TriangleAlert size={16} />{t('chatRescueChipText')}
        <button type="button" className="field-icon-button" aria-label={t('chatSwitchToNormalAria')} disabled={editorDisabled} onClick={() => setKind('message')}><X size={16} /></button>
      </div>}
      {task && <div className="field-chat-compose-chip"><Link2 size={16} /><span>{taskBadge(task.label)}</span><button type="button" className="field-icon-button"
        aria-label={task.referenceKind === 'booth' ? t('chatRemoveBoothRefAria') : t('chatRemoveTaskLinkAria')} disabled={editorDisabled} onClick={() => setTask(null)}><X size={16} /></button></div>}
      </div> : undefined}
    />}
    <ChatDialog open={active && Boolean(error) && errorOpen} title={t('chatErrorDialogTitle')} onClose={() => setErrorOpen(false)}><p>{error}</p></ChatDialog>
    <MemberProfileCardDialog
      client={client}
      viewerUserId={userId}
      target={profileTarget}
      onClose={() => setProfileTarget(null)}
      scene="expressive"
    />
  </section>;
}
