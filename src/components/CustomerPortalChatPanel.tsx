import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { validateUploadImageInput } from '../lib/upload-image.ts';
import { ImageHdToggle } from './ImageHdToggle.tsx';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AlertTriangle,
  Eye,
  Image as ImageIcon,
  ImageOff, X,
  Lock,
  MessageSquare,
  RotateCw,
  TriangleAlert,
} from 'lucide-react';
import {
  CUSTOMER_PORTAL_CHAT_IMAGE_ACCEPT, CUSTOMER_PORTAL_MAX_CHAT_IMAGES,
  CustomerPortalPolicyError, CustomerPortalQuotaError, createCustomerPortalChatImageDraft, discardCustomerPortalChatImages,
  isCustomerPortalChatImagePath, signCustomerPortalChatImages, uploadCustomerPortalChatImage,
  CustomerPortalAccessError,
  CustomerPortalLockedError,
  CustomerPortalReadOnlyError,
  loadCustomerPortalChatMessages,
  sendCustomerPortalChatMessage,
  type CustomerPortalAuthorizedChatRoom,
  type CustomerPortalChatMessage,
  type CustomerPortalInfo,
} from '../lib/customer-portal.ts';
import { getLocale } from '../i18n/index.ts';
import {
  getPortalTranslator, portalChatRoomDisplay, portalRoomKindLabel, usePortalMessages,
} from '../i18n/portal.ts';
import { PortalImageLightbox, type PortalImagePreviewItem, type SignedDemandImageEntry } from './PortalDemandImages.tsx';
import { fieldChatBoothPlainText } from '../lib/field-chat-booths.ts';
import { fieldChatAtEnd } from '../lib/field-chat-scroll.ts';
import { formatFieldMessageTime, getJstDateTimeParts, jstCalendarDayKey } from '../lib/field-message-time.ts';
import { operationId } from '../lib/id.ts';
import { Button } from '../ui/index.ts';
import { useFieldMessageJstNow } from './FieldMessageBubble.tsx';
import { useReverseSwipeDismissKeyboard } from './useFieldComposerMotion.ts';
import {
  extractClipboardImageFiles,
  UnifiedChatComposer,
  useChatComposerViewport,
  type UnifiedComposerPendingImage,
} from './chat-composer/index.ts';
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
  /** Controlled room selection; falls back to internal state when omitted. */
  selectedRoomId?: string;
  onSelectRoom?: (roomId: string) => void;
  onSendingRoomChange?: (roomId: string | null) => void;
  /** Hide the built-in room strip when the host renders `PortalChatRoomTabs` elsewhere. */
  hideRoomTabs?: boolean;
};

export type PortalChatRoomTabsProps = {
  rooms: readonly CustomerPortalAuthorizedChatRoom[];
  days: readonly string[];
  selectedRoomId: string;
  sendingRoomId?: string | null;
  onSelectRoom: (roomId: string) => void;
  className?: string;
};

type RoomDraftState = {
  body: string;
  attempt: { body: string; imagesKey: string; operationId: string } | null;
};

type PortalChatSyncStatus = 'loading' | 'ready' | 'offline' | 'denied';

const MAX_CHAT_BODY = 2000;
const CHAT_PAGE_SIZE = 50;
const CHAT_POLL_MS = 5_000;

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

/**
 * Day divider label in Japan Standard Time: `MM/DD` within the current JST year and
 * `YYYY/MM/DD` otherwise, so the same month/day of different years never read alike.
 */
function dayDividerLabel(value: string, now: Date): string {
  const target = getJstDateTimeParts(value);
  if (!target) return '';
  const monthDay = `${String(target.month).padStart(2, '0')}/${String(target.day).padStart(2, '0')}`;
  const reference = getJstDateTimeParts(now);
  return reference && reference.year === target.year ? monthDay : `${String(target.year).padStart(4, '0')}/${monthDay}`;
}

export function PortalChatRoomTabs({
  rooms,
  days,
  selectedRoomId,
  sendingRoomId = null,
  onSelectRoom,
  className,
}: PortalChatRoomTabsProps) {
  const { locale, t } = usePortalMessages();
  return (
    <div className={className ? `portal-chat__rooms ${className}` : 'portal-chat__rooms'} role="tablist" aria-label={t('chatRoomsAria')}>
      {rooms.map(room => {
        const selected = room.roomId === selectedRoomId;
        const writable = room.permission === 'write';
        const display = portalChatRoomDisplay(room, days, locale);
        const switchBlocked = sendingRoomId != null && !selected;
        return (
          <button
            key={room.roomId}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={display.ariaLabel}
            title={selected ? undefined : display.ariaLabel}
            disabled={switchBlocked}
            className="portal-chat__room-pill"
            data-selected={selected || undefined}
            data-compact={!selected || undefined}
            data-permission={room.permission}
            onClick={() => {
              if (!switchBlocked) onSelectRoom(room.roomId);
            }}
          >
            {selected ? (
              <>
                <span className="portal-chat__room-kind">{portalRoomKindLabel(room.kind, locale)}</span>
                {display.dateLabel && (
                  <span className="portal-chat__room-day ui-num">{display.dateLabel}</span>
                )}
                <span className="portal-chat__room-label">{room.label}</span>
                <span className="portal-chat__room-perm" data-permission={room.permission}>
                  {writable ? t('chatPermWrite') : t('chatPermRead')}
                </span>
              </>
            ) : (
              <span className="portal-chat__room-label">{room.label}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Single slim header row. With `roomTabs` (mobile in-panel strip) the selected room pill already
 * carries the room title and permission, so the header merges the strip instead of repeating them.
 * The sync indicator only appears for abnormal states; the normal polling state stays silent.
 */
function PortalChatHeader({
  scene,
  status,
  heading,
  permission,
  roomTabs,
  onRefresh,
}: {
  scene: NonNullable<CustomerPortalChatPanelProps['scene']>;
  status: PortalChatSyncStatus;
  heading: string;
  permission: CustomerPortalAuthorizedChatRoom['permission'];
  roomTabs?: ReactNode;
  onRefresh: () => void;
}) {
  const { t } = usePortalMessages();
  return (
    <header className="portal-chat__header" data-layout={roomTabs ? 'tabs' : 'title'}>
      {roomTabs ?? (
        <div className="portal-chat__header-main">
          <strong className="portal-chat__header-title" title={heading}>{heading}</strong>
          <span className="portal-chat__header-perm" data-permission={permission}>
            {permission === 'write' ? t('chatPermWrite') : t('chatPermRead')}
          </span>
        </div>
      )}
      {status !== 'ready' && (
        <span className="portal-chat__sync-status" data-status={status} role="status">
          {status === 'loading' ? t('chatSyncLoading') : status === 'denied' ? t('chatSyncDenied') : t('chatSyncOffline')}
        </span>
      )}
      {roomTabs ? (
        <Button
          variant="ghost"
          size="icon"
          scene={scene}
          className="portal-chat__refresh size-8"
          aria-label={t('chatRefreshAria')}
          title={t('chatRefreshAria')}
          disabled={status === 'loading'}
          onClick={onRefresh}
        >
          <RotateCw size={15} aria-hidden="true" />
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          scene={scene}
          className="portal-chat__refresh h-7 px-2"
          disabled={status === 'loading'}
          onClick={onRefresh}
        >
          <RotateCw size={13} aria-hidden="true" />
          {t('chatRefreshBtn')}
        </Button>
      )}
    </header>
  );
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
  selectedRoomId: controlledRoomId,
  onSelectRoom,
  onSendingRoomChange,
  hideRoomTabs = false,
}: CustomerPortalChatPanelProps) {
  const { locale, t } = usePortalMessages();
  const rooms = portal.chatRooms;
  const effectiveDays = days ?? portal.days;
  const isControlled = controlledRoomId !== undefined;
  const [internalRoomId, setInternalRoomId] = useState<string>(() => rooms[0]?.roomId ?? '');
  const selectedRoomId = controlledRoomId !== undefined ? controlledRoomId : internalRoomId;
  const [sendingRoomId, setSendingRoomId] = useState<string | null>(null);
  // The keyed room view reports its sync status and refresh action up so the header (and the
  // merged mobile room strip) stays mounted across room switches and keeps its scroll position.
  const [roomStatus, setRoomStatus] = useState<PortalChatSyncStatus>('loading');
  const roomRefreshRef = useRef<() => void>(() => {});
  const draftsRef = useRef<Map<string, RoomDraftState>>(new Map());
  const onSelectRoomRef = useRef(onSelectRoom);
  onSelectRoomRef.current = onSelectRoom;
  const onSendingRoomChangeRef = useRef(onSendingRoomChange);
  onSendingRoomChangeRef.current = onSendingRoomChange;

  useEffect(() => {
    if (isControlled) return;
    if (!rooms.length) {
      setInternalRoomId('');
      return;
    }
    if (!rooms.some(room => room.roomId === internalRoomId)) {
      setInternalRoomId(rooms[0]!.roomId);
    }
  }, [rooms, internalRoomId, isControlled]);

  const selectRoom = useCallback((roomId: string) => {
    setInternalRoomId(roomId);
    onSelectRoomRef.current?.(roomId);
  }, []);

  const updateSendingRoom = useCallback((roomId: string | null) => {
    setSendingRoomId(roomId);
    onSendingRoomChangeRef.current?.(roomId);
  }, []);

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
  const currentHeading = useMemo(
    () => (currentRoom ? portalChatRoomDisplay(currentRoom, effectiveDays, locale).heading : ''),
    [currentRoom, effectiveDays, locale],
  );

  if (!rooms.length || !currentRoom) {
    return (
      <section data-ui-scene={scene} data-mobile-shell={mobileShell || undefined} className="portal-chat portal-chat--empty" aria-label={t('chatSectionAria')}>
        <MessageSquare size={22} aria-hidden="true" />
        <p>{t('chatNoRooms')}</p>
      </section>
    );
  }

  return (
    <section data-mobile-shell={mobileShell || undefined} className="portal-chat" aria-label={t('chatSectionAria')} data-ui-scene={scene}>
      <div className="portal-chat__shell">
        <PortalChatHeader
          scene={scene}
          status={roomStatus}
          heading={currentHeading}
          permission={currentRoom.permission}
          roomTabs={hideRoomTabs ? undefined : (
            <PortalChatRoomTabs
              rooms={rooms}
              days={effectiveDays}
              selectedRoomId={currentRoom.roomId}
              sendingRoomId={sendingRoomId}
              onSelectRoom={selectRoom}
            />
          )}
          onRefresh={() => (roomStatus === 'denied' ? onReloadPortal() : roomRefreshRef.current())}
        />

        <PortalChatRoomView scene={scene}
          mobileShell={mobileShell}
          key={portal.linkId + '/' + currentRoom.roomId}
          client={client}
          token={token}
          portal={portal}
          days={effectiveDays}
          room={currentRoom}
          active={active}
          initialDraft={draftsRef.current.get(currentRoom.roomId)}
          refreshHandleRef={roomRefreshRef}
          onStatusChange={setRoomStatus}
          onDraftChange={handleDraftChange}
          onSendingChange={busy => updateSendingRoom(busy ? currentRoom.roomId : null)}
          onReloadPortal={onReloadPortal}
        />
      </div>
    </section>
  );
}

type PendingImage = {
  id: string; previewUrl: string; name: string; state: 'uploading' | 'ready' | 'error'; path?: string;
  hd?: boolean;
};

export function PortalChatPendingThumbnail({ item, sending, onRemove }: {
  item: PendingImage; sending: boolean; onRemove: (id: string) => void;
}) {
  const { t } = usePortalMessages();
  return <li className="portal-chat__composer-thumb" data-state={item.state}>
    <img src={item.previewUrl} alt={item.name || t('chatPendingImageAlt')} />
    {item.state === 'ready' && item.hd && <span className="portal-chat__composer-thumb-hd" title={t('chatHdUploadedTitle')}>HD</span>}
    {item.state === 'uploading' && <span className="portal-chat__composer-thumb-progress" role="status" aria-label={t('chatUploadingAria')} />}
    {item.state === 'error' && <span className="portal-chat__thumb-error">{t('chatUploadError')}</span>}
    <button type="button" className="portal-chat__composer-thumb-remove" aria-label={t('chatRemoveImageAria', { name: item.name })}
      disabled={sending} onClick={() => onRemove(item.id)}><X size={12} aria-hidden="true" /></button>
  </li>;
}

function messageImages(message: CustomerPortalChatMessage) {
  return message.authorKind === 'customer_portal' && Array.isArray(message.images)
    ? message.images.filter(isCustomerPortalChatImagePath) : [];
}

function useRoomImageUrls(client: SupabaseClient, token: string, roomId: string, active: boolean,
  messages: readonly CustomerPortalChatMessage[]) {
  const cache = useRef(new Map<string, SignedDemandImageEntry>());
  const failures = useRef(new Set<string>());
  const [signedUrls, setSignedUrls] = useState(() => new Map(cache.current));
  const [failedPaths, setFailedPaths] = useState(() => new Set(failures.current));
  const visiblePaths = useRef<string[]>([]);
  const refresh = useRef<() => void>(() => {});
  const pathsKey = useMemo(() => [...new Set(messages.flatMap(messageImages))].join(','), [messages]);
  const cacheUrl = useCallback((path: string, url: string, expiresAt: string) => {
    cache.current.set(path, { url, expiresAtMs: Date.parse(expiresAt) || Date.now() + 50 * 60_000 });
    setSignedUrls(new Map(cache.current));
  }, []);
  function markFailedPath(path: string) {
    failures.current.add(path);
    setFailedPaths(new Set(failures.current));
  }
  function retrySignedImage(path: string) {
    failures.current.delete(path);
    cache.current.delete(path);
    setSignedUrls(new Map(cache.current));
    setFailedPaths(new Set(failures.current));
    refresh.current();
  }
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let signing = false;
    let queued = false;
    async function signMissing() {
      if (controller.signal.aborted) return;
      if (signing) { queued = true; return; }
      const missing = visiblePaths.current.filter(path => !failures.current.has(path)
        && (cache.current.get(path)?.expiresAtMs ?? 0) - Date.now() < 60_000);
      signing = true;
      try {
        for (let i = 0; i < missing.length; i += 30) {
          const batch = missing.slice(i, i + 30);
          try {
            const result = await signCustomerPortalChatImages(client, token, roomId, batch, controller.signal);
            if (controller.signal.aborted) return;
            const expiresAtMs = Date.parse(result.expiresAt) || Date.now() + 50 * 60_000;
            for (const path of batch) {
              const url = result.urls[path];
              if (url) cache.current.set(path, { url, expiresAtMs });
              else failures.current.add(path);
            }
            setSignedUrls(new Map(cache.current));
          } catch {
            if (controller.signal.aborted) return;
            batch.forEach(path => failures.current.add(path));
          }
          setFailedPaths(new Set(failures.current));
        }
      } finally {
        signing = false;
        if (queued && !controller.signal.aborted) {
          queued = false;
          void signMissing();
        }
      }
    }
    refresh.current = () => void signMissing();
    refresh.current();
    const timer = window.setInterval(refresh.current, 30_000);
    return () => {
      controller.abort();
      refresh.current = () => {};
      window.clearInterval(timer);
    };
  }, [client, token, roomId, active]);
  useEffect(() => {
    visiblePaths.current = pathsKey ? pathsKey.split(',') : [];
    refresh.current();
  }, [pathsKey]);
  return { signedUrls, failedPaths, markFailedPath, retrySignedImage, cacheUrl };
}

function PortalChatRoomView({
  scene,
  mobileShell = false,
  client,
  token,
  portal,
  days,
  room,
  active,
  initialDraft,
  refreshHandleRef,
  onStatusChange,
  onDraftChange,
  onSendingChange,
  onReloadPortal,
}: {
  scene: NonNullable<CustomerPortalChatPanelProps['scene']>;
  /** Mobile shell: the composer follows the virtual keyboard and a downward swipe dismisses it. */
  mobileShell?: boolean;
  client: SupabaseClient;
  token: string;
  portal: CustomerPortalInfo;
  days: readonly string[];
  room: CustomerPortalAuthorizedChatRoom;
  active: boolean;
  initialDraft?: RoomDraftState;
  /** Host-owned handle so the persistent header can trigger this room's sync. */
  refreshHandleRef: { current: () => void };
  onStatusChange: (status: PortalChatSyncStatus) => void;
  onDraftChange: (roomId: string, next: RoomDraftState) => void;
  onSendingChange: (sending: boolean) => void;
  onReloadPortal: () => void;
}) {
  const { locale, t } = usePortalMessages();
  const displayCode = useBoothCodeDisplay();
  const [messages, setMessages] = useState<CustomerPortalChatMessage[]>([]);
  const [status, setStatus] = useState<PortalChatSyncStatus>('loading');
  const [syncError, setSyncError] = useState('');
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [draft, setDraft] = useState(() => initialDraft?.body ?? '');
  const [hdImages, setHdImages] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [retryAvailable, setRetryAvailable] = useState(false);

  const roomRootRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messageNow = useFieldMessageJstNow();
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
  // Last measured transcript height: a change means the composer or viewport resized the log, not the user scrolling.
  const lastTranscriptHeightRef = useRef(0);
  const composingRef = useRef(false);
  const attemptRef = useRef<RoomDraftState['attempt']>(initialDraft?.attempt ?? null);

  const roomDisplay = useMemo(() => portalChatRoomDisplay(room, days, locale), [room, days, locale]);
  const draftLimitId = useId();
  const canWritePermission = room.permission === 'write';
  const eventClosed = portal.eventClosed;
  const missingCustomerName = canWritePermission && !eventClosed && !portal.hasValidCustomerName;
  const canSendNow = Boolean(
    room.canSend && canWritePermission && !eventClosed && portal.hasValidCustomerName && status !== 'denied',
  );

  const chatImagesSupported = Boolean(portal.chatImagesSupported);
  const canSendImages = Boolean(chatImagesSupported && canSendNow && portal.accessMode === 'editable' && !portal.cutoffLocked);
  const imageDisabledReason = !canSendNow ? t('chatImageDisabledCannotSend') : portal.accessMode !== 'editable'
    ? t('chatImageDisabledReadOnly') : t('chatImageDisabledCutoff');
  const [lightbox, setLightbox] = useState<{ items: PortalImagePreviewItem[]; index: number } | null>(null);
  const { signedUrls, failedPaths, cacheUrl, markFailedPath, retrySignedImage } =
    useRoomImageUrls(client, token, room.roomId, active && status !== 'denied', messages);
  const [imageNotice, setImageNotice] = useState('');
  const pendingRef = useRef<PendingImage[]>([]);
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const sendingRef = useRef(false);
  const draftTracker = useMemo(() => createCustomerPortalChatImageDraft(paths => {
    void discardCustomerPortalChatImages(client, token, room.roomId, paths).catch(() => {});
  }), [client, token, room.roomId]);

  function replacePending(next: PendingImage[]) {
    pendingRef.current = next;
    setPendingImages(next);
  }
  // Synchronous ownership lets overlapping picker, paste and drop events share the same three slots.
  const releasePending = useCallback(() => {
    pendingRef.current.forEach(image => URL.revokeObjectURL(image.previewUrl));
    pendingRef.current = [];
    draftTracker.retain([]);
  }, [draftTracker]);
  useEffect(() => releasePending, [releasePending]);
  useEffect(() => {
    if (canSendImages || sending) return;
    releasePending();
    setPendingImages([]);
    setImageNotice('');
  }, [canSendImages, sending, releasePending]);

  function handleRemoveDraftImage(id: string) {
    if (sendingRef.current) return;
    const item = pendingRef.current.find(image => image.id === id);
    if (!item) return;
    URL.revokeObjectURL(item.previewUrl);
    const remaining = pendingRef.current.filter(image => image.id !== id);
    replacePending(remaining);
    draftTracker.retain(remaining.flatMap(image => image.path ?? []));
    setImageNotice('');
  }

  async function uploadImage(item: PendingImage, file: File, signal: AbortSignal) {
    try {
      const result = await uploadCustomerPortalChatImage(client, token, room.roomId, file, signal, { hd: item.hd });
      draftTracker.add(result.path);
      if (signal.aborted || !pendingRef.current.some(image => image.id === item.id)) {
        draftTracker.retain(pendingRef.current.flatMap(image => image.path ?? []));
        return;
      }
      cacheUrl(result.path, result.url, result.expiresAt);
      replacePending(pendingRef.current.map(image => image.id === item.id
        ? { ...image, state: 'ready', path: result.path, hd: result.hd } : image));
    } catch (cause) {
      if (signal.aborted || !pendingRef.current.some(image => image.id === item.id)) return;
      replacePending(pendingRef.current.map(image => image.id === item.id ? { ...image, state: 'error' } : image));
      setImageNotice((cause instanceof Error ? cause.message : t('chatUploadFailedFallback')) + t('chatRemoveFailedImagePrompt'));
      if (cause instanceof CustomerPortalAccessError || cause instanceof CustomerPortalReadOnlyError
        || cause instanceof CustomerPortalLockedError || cause instanceof CustomerPortalPolicyError) onReloadRef.current();
    }
  }

  function handleAddImageFiles(files: File[]) {
    const signal = actionControllerRef.current?.signal;
    if (!canSendImages || sendingRef.current || !signal || signal.aborted) return;
    const warnings = new Set<string>();
    for (const file of files) {
      try { validateUploadImageInput(file); }
      catch (cause) { warnings.add(cause instanceof Error ? cause.message : t('errInvalidImageFile')); continue; }
      if (pendingRef.current.length >= CUSTOMER_PORTAL_MAX_CHAT_IMAGES) { warnings.add(t('chatMaxImagesNotice')); break; }
      const item: PendingImage = { id: operationId(), previewUrl: URL.createObjectURL(file), name: file.name, state: 'uploading', hd: hdImages };
      replacePending([...pendingRef.current, item]);
      void uploadImage(item, file, signal);
    }
    setImageNotice([...warnings].join(' '));
  }

  const readyImagePaths = pendingImages.flatMap(image => image.state === 'ready' && image.path ? [image.path] : []);
  const hasUploadingImages = pendingImages.some(image => image.state === 'uploading');
  const hasErrorImages = pendingImages.some(image => image.state === 'error');
  const applyReadDenial = useCallback((message: string) => {
    setLightbox(null);
    setMessages([]);
    setHasOlder(false);
    afterCursorRef.current = undefined;
    initializedRef.current = false;
    setStatus('denied');
    setSyncError(message || getPortalTranslator(getLocale())('chatDeniedFallback'));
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

  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  useEffect(() => {
    onStatusChangeRef.current(status);
  }, [status]);

  useEffect(() => {
    refreshHandleRef.current = () => refreshRef.current();
    return () => {
      refreshHandleRef.current = () => {};
    };
  }, [refreshHandleRef]);

  // UnifiedChatComposer auto-grows its textarea (child layout effects run first). A growing composer or
  // pending-image tray shrinks the transcript in the same layout pass; keep the newest message in view.
  useLayoutEffect(() => {
    const log = transcriptRef.current;
    if (active && log && followEndRef.current && restoreScrollRef.current === null) {
      log.scrollTop = log.scrollHeight;
      if (log.clientHeight > 0) lastTranscriptHeightRef.current = log.clientHeight;
    }
  }, [draft, pendingImages.length, active]);

  // Mobile virtual keyboard: useChatComposerViewport writes the (strictly >= 0) keyboard overlap onto the
  // room root as --chat-composer-keyboard-offset. The composer does not sit at the very bottom of the
  // layout viewport (the portal thumb bar and safe area lie below it), so the at-rest distance is measured
  // into --portal-chat-dock-gap and CSS lifts the room only by the overlap beyond it.
  const keyboardFollow = active && mobileShell;
  const { keyboardVisible } = useChatComposerViewport({
    enabled: keyboardFollow, containerRef: roomRootRef, targetRef: roomRootRef,
  });
  useLayoutEffect(() => {
    const root = roomRootRef.current;
    if (!root) return;
    if (!keyboardFollow) {
      root.style.removeProperty('--portal-chat-dock-gap');
      return;
    }
    // Measured only while the keyboard is down, so the lift itself never feeds back into the gap.
    if (keyboardVisible) return;
    const measure = () => {
      const layoutBottom = Math.max(document.documentElement.clientHeight, window.innerHeight);
      const gap = Math.max(0, Math.round(layoutBottom - root.getBoundingClientRect().bottom));
      root.style.setProperty('--portal-chat-dock-gap', `${gap}px`);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [keyboardFollow, keyboardVisible]);
  // A deliberate downward swipe over the transcript (or the composer) blurs the input and drops the keyboard.
  useReverseSwipeDismissKeyboard({
    containerRef: roomRootRef, composerRef: formRef, inputRef: textareaRef,
    enabled: keyboardFollow && canSendNow,
  });
  useEffect(() => {
    // Mobile keyboards label their return key "send"; UnifiedChatComposer has no prop for it.
    // Runs every commit because the writable composer mounts and unmounts with the room's permission state.
    const textarea = textareaRef.current;
    if (textarea && textarea.enterKeyHint !== 'send') textarea.enterKeyHint = 'send';
  });

  useLayoutEffect(() => {
    const log = transcriptRef.current;
    if (!active || !log) return;
    lastTranscriptHeightRef.current = log.clientHeight;
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const height = log.clientHeight;
      if (height <= 0 || height === lastTranscriptHeightRef.current) return;
      lastTranscriptHeightRef.current = height;
      if (followEndRef.current && restoreScrollRef.current === null) {
        const target = Math.max(0, log.scrollHeight - height);
        if (Math.abs(log.scrollTop - target) > 1) log.scrollTop = target;
      }
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, [active]);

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
          { after: cursor, includeImages: chatImagesSupported },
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
            { after: afterCursorRef.current, includeImages: chatImagesSupported },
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
        setSyncError(cause instanceof Error ? cause.message : getPortalTranslator(getLocale())('chatSyncErrorFallback'));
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
  }, [client, token, room.roomId, active, chatImagesSupported, applyReadDenial]);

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
        { before: oldest.sequence, includeImages: chatImagesSupported },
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
      setSyncError(cause instanceof Error ? cause.message : getPortalTranslator(getLocale())('chatLoadOlderErrorFallback'));
    } finally {
      if (!signal?.aborted) setLoadingOlder(false);
    }
  }, [client, token, room.roomId, loadingOlder, messages, status, chatImagesSupported, applyReadDenial]);

  const submitMessage = useCallback(
    async (bodyText: string) => {
      if (!canSendNow || sendingRef.current || codePointCount(bodyText) > MAX_CHAT_BODY) return;
      const images = pendingRef.current;
      if (images.some(image => image.state !== 'ready') || (images.length && !canSendImages)) return;
      const paths = images.flatMap(image => image.path ?? []);
      const imagesKey = paths.join(',');
      const trimmed = bodyText.trim();
      if (!trimmed && !paths.length) return;
      if (codePointCount(trimmed) > MAX_CHAT_BODY) {
        setSendError(getPortalTranslator(getLocale())('chatBodyTooLong', { max: MAX_CHAT_BODY }));
        return;
      }

      const opId =
        attemptRef.current && attemptRef.current.body === trimmed && attemptRef.current.imagesKey === imagesKey
          ? attemptRef.current.operationId
          : operationId();
      attemptRef.current = { body: trimmed, imagesKey, operationId: opId };
      onDraftChange(room.roomId, { body: bodyText, attempt: attemptRef.current });

      sendingRef.current = true;
      setSending(true);
      onSendingChangeRef.current(true);
      setSendError('');
      setRetryAvailable(false);
      const signal = actionControllerRef.current?.signal;
      try {
        const sent = await sendCustomerPortalChatMessage(
          client,
          token,
          { roomId: room.roomId, operationId: opId, body: trimmed, ...(chatImagesSupported ? { images: paths } : {}) },
          signal,
        );
        if (signal?.aborted) return;
        draftTracker.commit(paths);
        releasePending();
        setPendingImages([]);
        setImageNotice('');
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
          cause instanceof CustomerPortalLockedError || cause instanceof CustomerPortalPolicyError || cause instanceof CustomerPortalQuotaError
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
        setSendError(cause instanceof Error ? cause.message : getPortalTranslator(getLocale())('chatSendFailedFallback'));
      } finally {
        if (!signal?.aborted) {
          sendingRef.current = false;
          setSending(false);
          onSendingChangeRef.current(false);
        }
      }
    },
    [canSendNow, canSendImages, chatImagesSupported, room.roomId, client, token, onDraftChange, applyReadDenial, releasePending, draftTracker],
  );

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || composingRef.current || event.keyCode === 229) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      if (!event.repeat) void submitMessage(draft);
    }
  }

  const draftLength = codePointCount(draft);
  const draftOverLimit = draftLength > MAX_CHAT_BODY;
  const sendDisabled = !canSendNow || sending || draftOverLimit || hasUploadingImages || hasErrorImages
    || (pendingImages.length > 0 && !canSendImages) || (!draft.trim() && !readyImagePaths.length);
  const composerImages: UnifiedComposerPendingImage[] = pendingImages.map((item, index) => ({
    id: item.id,
    previewUrl: item.previewUrl,
    label: item.name || t('chatPendingImageAltIndexed', { index: index + 1 }),
    state: item.state,
    // Only a successfully uploaded HD attachment carries the corner badge.
    hd: item.state === 'ready' && Boolean(item.hd),
    onRemove: () => handleRemoveDraftImage(item.id),
  }));
  const composerNotices = sendError || draftOverLimit || imageNotice ? (
    <>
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
              disabled={sendDisabled}
              onClick={() => void submitMessage(draft)}
            >
              {t('chatRetrySendBtn')}
            </Button>
          )}
        </div>
      )}
      {draftOverLimit && (
        <div id={draftLimitId} className="portal-chat__send-error" data-kind="limit" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{t('chatBodyOverLimit', { max: MAX_CHAT_BODY, over: draftLength - MAX_CHAT_BODY })}</span>
        </div>
      )}
      {imageNotice && <small className="portal-chat__send-error" role="status">{imageNotice}</small>}
    </>
  ) : undefined;
  // With staged images the HD toggle rides in the tray; otherwise a slim row keeps it reachable before
  // picking (HD applies at upload time) or states why images are locked. Nothing renders without image support.
  const composerFooter = chatImagesSupported && canSendNow && pendingImages.length === 0 ? (
    canSendImages
      ? <ImageHdToggle scene={scene} mode="next" pressed={hdImages} onPressedChange={setHdImages} disabled={sending} />
      : <small className="portal-chat__composer-hint">{imageDisabledReason}</small>
  ) : undefined;

  return (
    <div ref={roomRootRef} className="portal-chat__room" data-keyboard-open={keyboardVisible || undefined}>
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
            {status === 'denied' ? t('reloadBtn') : t('retryBtn')}
          </Button>
        </div>
      )}

      <div
        ref={transcriptRef}
        className="portal-chat__transcript"
        role="log"
        aria-label={t('chatTranscriptAria', { heading: roomDisplay.heading })}
        aria-live="polite"
        onScroll={event => {
          const log = event.currentTarget;
          // Hidden tabs report zero-sized logs; resize-induced scroll events before
          // ResizeObserver adjusts scrollTop must not falsely cancel followEnd.
          if (!active || log.clientHeight <= 0) return;
          if (log.clientHeight !== lastTranscriptHeightRef.current) {
            lastTranscriptHeightRef.current = log.clientHeight;
            if (followEndRef.current && restoreScrollRef.current === null) {
              const target = Math.max(0, log.scrollHeight - log.clientHeight);
              if (Math.abs(log.scrollTop - target) > 1) log.scrollTop = target;
              return;
            }
          }
          followEndRef.current = fieldChatAtEnd(log);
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
              {loadingOlder ? t('chatLoadingOlder') : t('chatLoadOlderBtn')}
            </Button>
          </div>
        )}

        {!messages.length ? (
          <div className="portal-chat__empty">
            <MessageSquare size={20} aria-hidden="true" />
            <p>
              {status === 'loading'
                ? t('chatEmptyLoading')
                : status === 'denied'
                  ? t('chatEmptyDenied')
                  : t('chatEmptyNone')}
            </p>
          </div>
        ) : (
          <div className="portal-chat__messages">
            {messages.map((message, index) => {
              const previous = messages[index - 1];
              // JST calendar-day keys include the year, so the same month/day of different years never merge.
              const currentDay = jstCalendarDayKey(message.createdAt);
              const previousDay = previous ? jstCalendarDayKey(previous.createdAt) : '';
              const showDayDivider = Boolean(currentDay && currentDay !== previousDay);
              const dayLabel = showDayDivider ? dayDividerLabel(message.createdAt, messageNow) : '';
              const isCustomer = message.authorKind === 'customer_portal';
              const isOwn = Boolean(message.isOwn && isCustomer);
              const isRescue = message.kind === 'rescue';
              const displayBody = fieldChatBoothPlainText(message.body, displayCode);
              const customerImages = messageImages(message);
              const isInternalRefOnly = !displayBody.trim() && message.imageCount === 0 && customerImages.length === 0;
              // Same JST day: HH:mm; same JST year: MM/DD HH:mm; other years: YYYY/MM/DD HH:mm.
              const timeLabel = formatFieldMessageTime(message.createdAt, messageNow);

              return (
                <div key={message.id} className="portal-chat__entry">
                  {showDayDivider && dayLabel && (
                    <div className="portal-chat__day-divider" aria-label={dayLabel}>
                      <span>{dayLabel}</span>
                    </div>
                  )}
                  <article
                    className={`portal-chat__message${isOwn ? ' is-own' : ''}${isRescue ? ' is-rescue' : ''}`}
                    data-author-kind={message.authorKind}
                  >
                    <div className="portal-chat__meta">
                      <strong>{message.authorName}</strong>
                      {isCustomer && (
                        <span className="portal-chat__customer-badge" aria-label={t('chatCustomerBadgeAria')}>
                          {t('chatCustomerBadge')}
                        </span>
                      )}
                      {timeLabel && <time dateTime={message.createdAt}>{timeLabel}</time>}
                    </div>
                    <div className="portal-chat__bubble">
                      {isRescue && (
                        <strong className="portal-chat__rescue-tag">
                          <TriangleAlert size={14} aria-hidden="true" />
                          {t('chatRescueTag')}
                        </strong>
                      )}
                      {displayBody.trim() && <p>{displayBody}</p>}
                      {isInternalRefOnly && (
                        <p className="portal-chat__internal-ref" role="note">
                          {t('chatInternalRef')}
                        </p>
                      )}
                      {customerImages.length > 0 && <div className="portal-chat__bubble-images" data-count={String(Math.min(3, customerImages.length))}>
                        {customerImages.map((path, imgIndex) => {
                          const alt = t('chatAuthorImageAlt', { author: message.authorName, index: imgIndex + 1 });
                          const entry = signedUrls.get(path);
                          const failed = failedPaths.has(path);
                          return <button type="button" className="portal-chat__bubble-image" key={path}
                            aria-label={failed ? t('chatRetryLoadImageAria', { alt }) : t('chatPreviewImageAria', { alt })} disabled={!failed && !entry}
                            data-loading={!failed && !entry || undefined} onClick={() => {
                              if (failed) retrySignedImage(path);
                              else setLightbox({ index: imgIndex, items: customerImages.map((p, i) => ({
                                key: p, kind: 'demand', path: p, alt: t('chatAuthorImageAlt', { author: message.authorName, index: i + 1 }),
                              })) });
                            }}>
                            {failed ? <><ImageOff size={16} /><span>{t('retryBtn')}</span></> : entry &&
                              <img src={entry.url} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => markFailedPath(path)} />}
                          </button>;
                        })}
                      </div>}
                      {!isCustomer && message.imageCount > 0 && (
                        <div className="portal-chat__private-images" role="note">
                          <ImageIcon size={13} aria-hidden="true" />
                          <span>{t('chatPrivateImagesNote', { count: message.imageCount })}</span>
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
            <span>{t('chatReadOnlyBar')}</span>
          </div>
        ) : eventClosed ? (
          <div className="portal-chat__notice-bar" data-tone="warn" role="status">
            <Lock size={15} aria-hidden="true" />
            <span>{t('chatEventClosedBar')}</span>
          </div>
        ) : missingCustomerName ? (
          <div className="portal-chat__muted-composer">
            <div className="portal-chat__notice-bar" data-tone="warn" role="status">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{t('chatMissingNameBar')}</span>
            </div>
            <UnifiedChatComposer
              className="portal-chat__ucc"
              scene={scene}
              value=""
              onChange={() => {}}
              onSend={() => {}}
              disabled
              showAttach={false}
              ariaLabel={t('chatDisabledComposerAria')}
              placeholder={t('chatDisabledComposerPlaceholder')}
            />
          </div>
        ) : (
          <UnifiedChatComposer
            className="portal-chat__ucc"
            scene={scene}
            formRef={formRef}
            textareaRef={textareaRef}
            value={draft}
            onChange={nextValue => {
              // The sent draft stays put until the server confirms; the field keeps focus (and the keyboard) meanwhile.
              if (sendingRef.current) return;
              setDraft(nextValue);
              if (sendError) setSendError('');
              if (retryAvailable) setRetryAvailable(false);
            }}
            onSend={() => void submitMessage(draft)}
            ariaLabel={t('chatComposerAria')}
            placeholder={mobileShell ? t('chatComposerPlaceholderMobile') : t('chatComposerPlaceholderDesktop')}
            maxTextareaHeight={112}
            disabled={!canSendNow}
            sending={sending}
            uploading={hasUploadingImages}
            canSendOverride={!sendDisabled}
            sendLabel={retryAvailable ? t('chatRetrySendBtn') : t('chatSendBtn')}
            pendingImages={composerImages}
            maxImages={CUSTOMER_PORTAL_MAX_CHAT_IMAGES}
            showAttach={chatImagesSupported}
            onAttachFiles={chatImagesSupported ? handleAddImageFiles : undefined}
            attachAccept={CUSTOMER_PORTAL_CHAT_IMAGE_ACCEPT}
            attachDisabled={!canSendImages || sending}
            attachLabel={canSendImages ? t('chatAttachLabel') : imageDisabledReason}
            attachTitle={canSendImages
              ? (pendingImages.length >= CUSTOMER_PORTAL_MAX_CHAT_IMAGES ? t('chatAttachTitleFull') : t('chatAttachTitle'))
              : imageDisabledReason}
            keepFocusOnActions
            onKeyDown={handleKeyDown}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onPasteCustom={event => {
              // Every slot taken: say so instead of silently ignoring the pasted image.
              if (!canSendImages || sendingRef.current || pendingRef.current.length < CUSTOMER_PORTAL_MAX_CHAT_IMAGES) return;
              if (!extractClipboardImageFiles(event.clipboardData).length) return;
              event.preventDefault();
              setImageNotice(t('chatMaxImagesNotice'));
            }}
            inputAriaProps={{
              'aria-invalid': draftOverLimit || undefined,
              'aria-describedby': draftOverLimit ? draftLimitId : undefined,
            }}
            topSlot={composerNotices}
            trayExtra={chatImagesSupported && canSendImages
              ? <ImageHdToggle scene={scene} mode="next" pressed={hdImages} onPressedChange={setHdImages} disabled={sending} />
              : undefined}
            footerSlot={composerFooter}
          />
        )}
      </div>
      {lightbox && active && status !== 'denied' && <PortalImageLightbox open title={t('chatLightboxTitle')}
        items={lightbox.items} index={lightbox.index} signedUrls={signedUrls} failedPaths={failedPaths}
        onImageError={markFailedPath} onRetry={retrySignedImage} onIndexChange={index => setLightbox({ ...lightbox, index })}
        onOpenChange={open => { if (!open) setLightbox(null); }} />}
    </div>
  );
}
