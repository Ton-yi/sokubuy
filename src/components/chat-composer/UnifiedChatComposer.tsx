import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  ChangeEvent, ClipboardEvent, CSSProperties, DragEvent, FocusEvent, FormEvent, KeyboardEvent, MouseEvent, PointerEvent,
  ReactNode, RefObject,
} from 'react';
import {
  AtSign, Camera, Image as ImageIcon, ImagePlus, Images, SendHorizontal, Sparkles, TriangleAlert, X,
} from 'lucide-react';
import {
  canAcceptComposerDrop,
  evaluateUnifiedComposerState,
  extractClipboardImageFiles,
  type ComposerSendVisualState,
} from './chat-composer-state.ts';
import {
  ATTACH_HOLD_DELAY_MS,
  INITIAL_ATTACH_HOLD_STATE,
  beginAttachHold,
  finishAttachHold,
  moveAttachHold,
  openAttachHoldMenu,
  type AttachHoldState,
  type AttachMenuItemRect,
} from './attach-hold-menu.ts';
import { triggerCameraInput } from '../../lib/field-photos.ts';
import { useFieldDeepMessages } from '../../i18n/field-deep.ts';
import './chat-composer.css';

/**
 * Telegram-style shared message composer used by FieldChat, FieldTaskComments and
 * CustomerPortalChatPanel.
 *
 * Row layout (DOM order): [attach] [capsule: textarea (+ @)] [cancel] [send].
 * - The pending-image tray renders above the row only when it holds at least one image.
 * - The send button exposes `data-send-visual-state` (`idle` | `ready` | `sending`) for
 *   the spring pop / spinner cross-fade styling in `chat-composer.css`.
 * - Drag-and-drop and clipboard image paste are handled natively; plain-text paste is untouched.
 * - With `attachMenuActions`, holding the attach button (~235ms) pops a command menu above it;
 *   sliding onto an item highlights it and releasing runs it (outside = cancel). A quick tap
 *   keeps the original single-click file picker. State machine: `attach-hold-menu.ts`.
 *   If the browser refuses to open a picker from the release (touch drags), the touchend and the
 *   trailing trusted click retry it; failing those, the menu stays pinned for one plain tap.
 * - Hosts that float the composer over the keyboard can pair it with `useChatComposerViewport`,
 *   which writes `--chat-composer-keyboard-offset` onto the form element.
 */

export type UnifiedComposerPendingImage = {
  id: string;
  previewUrl?: string;
  label: string;
  state?: 'ready' | 'uploading' | 'error';
  hd?: boolean;
  onRemove: () => void;
};

/** Where a delivered batch of files came from; `hd` marks an explicit 高清原图 pick. */
export type UnifiedComposerAttachMeta = {
  hd?: boolean;
  source?: 'album' | 'camera' | 'hd' | 'paste' | 'drop';
};

/** One entry of the attach button's hold-and-slide command menu (rendered top to bottom). */
export type UnifiedComposerAttachCommand = {
  id: string;
  label: string;
  description?: string;
  icon?: 'album' | 'camera' | 'hd' | 'image';
  disabled?: boolean;
  /** Built-in picker opened synchronously on release (keeps the browser user activation). */
  picker?: 'album' | 'camera' | 'hd';
  onSelect?: () => void;
};

type DataAttrs = Record<string, string | boolean | undefined>;

export type UnifiedChatComposerProps = {
  value: string;
  onChange: (nextValue: string, event: ChangeEvent<HTMLTextAreaElement>) => void;
  /** Called on send-button click or form submit, only while sending is allowed. */
  onSend: () => void;
  placeholder?: string; ariaLabel?: string; maxLength?: number;
  pendingImages?: readonly UnifiedComposerPendingImage[];
  /** Defaults to 3. */
  maxImages?: number;
  /** Receives every picked / dropped / pasted image; the host enforces limits and messaging. */
  onAttachFiles?: (files: File[], meta?: UnifiedComposerAttachMeta) => void;
  /** Enables hold → slide → release commands on the attach button; a quick tap still opens the picker. */
  attachMenuActions?: readonly UnifiedComposerAttachCommand[];
  /** Defaults to `Boolean(onAttachFiles)`. */
  showAttach?: boolean;
  attachAccept?: string; attachLabel?: string; attachTitle?: string; attachDisabled?: boolean;
  sending?: boolean; uploading?: boolean; disabled?: boolean; readOnly?: boolean;
  /** Overrides the derived `canSend` (retry sends, over-length text, failed images). */
  canSendOverride?: boolean;
  sendLabel?: string; sendTitle?: string;
  onMentionTrigger?: () => void; mentionDisabled?: boolean; mentionLabel?: string;
  onCancel?: () => void; cancelLabel?: string;
  topSlot?: ReactNode; trayExtra?: ReactNode; popupSlot?: ReactNode;
  textareaOverlay?: ReactNode; footerSlot?: ReactNode;
  formRef?: RefObject<HTMLFormElement | null>;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  /** Prevents action buttons from stealing focus so the mobile keyboard does not flicker. */
  keepFocusOnActions?: boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onFocus?: () => void;
  onBlur?: (event: FocusEvent<HTMLTextAreaElement>) => void;
  onCompositionStart?: () => void; onCompositionEnd?: () => void;
  /** Runs before the built-in image paste; call `preventDefault()` to suppress it. */
  onPasteCustom?: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  inputDataAttrs?: DataAttrs;
  inputAriaProps?: {
    'aria-autocomplete'?: 'list' | 'none' | 'inline' | 'both';
    'aria-controls'?: string; 'aria-activedescendant'?: string;
    'aria-invalid'?: boolean; 'aria-describedby'?: string;
  };
  formDataAttrs?: DataAttrs;
  /** Defaults to 120 (px). */
  maxTextareaHeight?: number;
  className?: string;
  scene?: 'expressive' | 'crisp';
};

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

function cleanDataAttrs(attrs: DataAttrs | undefined): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  if (!attrs) return out;
  for (const [key, val] of Object.entries(attrs)) {
    if (val !== undefined && val !== false) out[key] = val;
  }
  return out;
}

function filterAcceptedFiles(files: ArrayLike<File>, accept: string): File[] {
  const list = Array.from(files);
  if (accept.trim() !== 'image/*') return list;
  return list.filter(file => file.type.toLowerCase().startsWith('image/'));
}

/** Swallow window for the synthetic click that trails a hold release / cancel. */
const ATTACH_CLICK_SUPPRESS_MS = 420;
/** How long a refused release waits for its touchend / trailing click before pinning the menu. */
const ATTACH_RELEASE_RETRY_MS = 120;

const ATTACH_COMMAND_ICONS = {
  album: Images,
  camera: Camera,
  hd: Sparkles,
  image: ImageIcon,
} as const;

function attachCommandIcon(command: UnifiedComposerAttachCommand) {
  return ATTACH_COMMAND_ICONS[command.icon ?? command.picker ?? 'image'];
}

function tryVibrate(durationMs: number) {
  try { globalThis.navigator?.vibrate?.(durationMs); } catch { /* Haptics are best-effort. */ }
}

function PendingThumb({ image, removeDisabled, onActionPointerDown }: {
  image: UnifiedComposerPendingImage;
  removeDisabled: boolean;
  onActionPointerDown?: (event: PointerEvent<HTMLButtonElement>) => void;
}) {
  const { t } = useFieldDeepMessages();
  const state = image.state ?? 'ready';
  return (
    <div
      className="ucc-thumb"
      role="listitem"
      data-image-state={state}
      data-hd={image.hd ? 'true' : undefined}
      title={image.label}
    >
      {image.previewUrl
        ? <img className="ucc-thumb__img" src={image.previewUrl} alt={image.label} draggable={false} decoding="async" />
        : (
          <span className="ucc-thumb__placeholder" role="img" aria-label={image.label}>
            <ImageIcon size={18} aria-hidden="true" />
          </span>
        )}
      {image.hd && <span className="ucc-thumb__hd" aria-label={t('uccHdAria')}>HD</span>}
      {state === 'uploading' && (
        <span className="ucc-thumb__status" role="status" aria-label={t('uccImageUploadingAria', { label: image.label })}>
          <span className="ucc-spinner ucc-spinner--sm" aria-hidden="true" />
        </span>
      )}
      {state === 'error' && (
        <span className="ucc-thumb__status ucc-thumb__status--error" role="img" aria-label={t('uccImageFailedAria', { label: image.label })}>
          <TriangleAlert size={16} aria-hidden="true" />
        </span>
      )}
      <button
        type="button" className="ucc-thumb__remove" aria-label={t('uccRemoveImageAria', { label: image.label })} title={t('uccRemoveTitle')}
        disabled={removeDisabled} onPointerDown={onActionPointerDown} onClick={image.onRemove}
      >
        <X size={12} strokeWidth={2.6} aria-hidden="true" />
      </button>
    </div>
  );
}

export function UnifiedChatComposer(props: UnifiedChatComposerProps) {
  const { t } = useFieldDeepMessages();
  const {
    value, onChange, onSend, placeholder, ariaLabel, maxLength,
    pendingImages = [], maxImages = 3, onAttachFiles, attachMenuActions,
    attachAccept = 'image/*', attachLabel: attachLabelProp, attachTitle, attachDisabled = false,
    sending = false, uploading = false, disabled = false, readOnly = false, canSendOverride,
    sendLabel: sendLabelProp, sendTitle,
    onMentionTrigger, mentionDisabled = false, mentionLabel: mentionLabelProp,
    onCancel, cancelLabel: cancelLabelProp,
    topSlot, trayExtra, popupSlot, textareaOverlay, footerSlot,
    formRef, textareaRef, keepFocusOnActions = false,
    onKeyDown, onFocus, onBlur, onCompositionStart, onCompositionEnd, onPasteCustom,
    inputDataAttrs, inputAriaProps, formDataAttrs,
    maxTextareaHeight = 120, className, scene = 'expressive',
  } = props;
  const attachLabel = attachLabelProp ?? t('chatAttachBtn');
  const sendLabel = sendLabelProp ?? t('chatSendBtn');
  const mentionLabel = mentionLabelProp ?? t('chatMentionBtn');
  const cancelLabel = cancelLabelProp ?? t('uccCancelDefault');
  const showAttach = props.showAttach ?? Boolean(onAttachFiles);

  const state = evaluateUnifiedComposerState({
    text: value, pendingImageCount: pendingImages.length, maxImages, sending, uploading, disabled, readOnly,
  });
  const canSend = canSendOverride ?? state.canSend;
  // Busy always wins; otherwise the (possibly overridden) canSend decides between ready and idle.
  const sendVisualState: ComposerSendVisualState = state.sendVisualState === 'sending'
    ? 'sending'
    : canSend ? 'ready' : 'idle';
  const remainingSlots = Math.max(0, maxImages - pendingImages.length);
  const canAttach = Boolean(onAttachFiles) && state.canAttachMore && !attachDisabled;

  const innerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // ---- Attach hold-and-slide command menu --------------------------------------
  const holdMenuEnabled = Boolean(attachMenuActions && attachMenuActions.length > 0 && canAttach);
  const hasCameraPicker = Boolean(attachMenuActions?.some(command => command.picker === 'camera'));
  const pendingPickMetaRef = useRef<UnifiedComposerAttachMeta | undefined>(undefined);
  const pendingDirectRetryRef = useRef<(() => void) | undefined>(undefined);
  /** Released command the browser refused to open; its touchend retry or trailing click may still open it. */
  const pendingReleaseCommandRef = useRef<UnifiedComposerAttachCommand | undefined>(undefined);
  const holdStateRef = useRef<AttachHoldState>(INITIAL_ATTACH_HOLD_STATE);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdDetachRef = useRef<(() => void) | null>(null);
  const suppressNextClickUntilRef = useRef(0);
  const attachWrapRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());
  const menuActionsRef = useRef(attachMenuActions);
  useIsomorphicLayoutEffect(() => { menuActionsRef.current = attachMenuActions; }, [attachMenuActions]);
  const [holdMenuOpen, setHoldMenuOpen] = useState(false);
  const [holdActiveId, setHoldActiveId] = useState<string | null>(null);
  /** Nothing could open the picker after release: the menu stays up and one plain tap on the item opens it. */
  const [holdMenuPinned, setHoldMenuPinned] = useState(false);

  const clearPendingDirectRetry = useCallback(() => {
    pendingDirectRetryRef.current?.();
    pendingDirectRetryRef.current = undefined;
  }, []);

  const stopHoldTracking = useCallback(() => {
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    holdDetachRef.current?.();
    holdDetachRef.current = null;
  }, []);

  const resetHold = useCallback((suppressClick: boolean) => {
    stopHoldTracking();
    clearPendingDirectRetry();
    pendingReleaseCommandRef.current = undefined;
    holdStateRef.current = INITIAL_ATTACH_HOLD_STATE;
    if (suppressClick) suppressNextClickUntilRef.current = performance.now() + ATTACH_CLICK_SUPPRESS_MS;
    setHoldMenuOpen(false);
    setHoldActiveId(null);
    setHoldMenuPinned(false);
  }, [stopHoldTracking, clearPendingDirectRetry]);

  // Unmount: drop the timer, every window listener, and any pending iOS touchend retry.
  useEffect(() => () => {
    stopHoldTracking();
    clearPendingDirectRetry();
  }, [stopHoldTracking, clearPendingDirectRetry]);
  // Clear pending meta if the user dismisses the native file chooser without picking files.
  useEffect(() => {
    const input = fileInputRef.current;
    if (!input) return;
    const clearPendingMeta = () => { pendingPickMetaRef.current = undefined; };
    input.addEventListener('cancel', clearPendingMeta);
    return () => input.removeEventListener('cancel', clearPendingMeta);
  }, [showAttach]);
  // The button became unavailable mid-hold or while the menu waits for a tap (slots filled,
  // sending, disabled): cancel safely.
  useEffect(() => {
    if (!holdMenuEnabled && (holdMenuOpen || holdStateRef.current.phase !== 'idle')) resetHold(true);
  }, [holdMenuEnabled, holdMenuOpen, resetHold]);
  // Once released (retrying or pinned), a press outside the attach control or Escape closes the menu.
  // During the hold itself the gesture listeners own cancellation.
  useEffect(() => {
    if (!holdMenuOpen) return;
    const released = () => holdStateRef.current.phase === 'idle';
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!released() || (event.target instanceof Node && attachWrapRef.current?.contains(event.target))) return;
      resetHold(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !released()) return;
      event.stopPropagation();
      resetHold(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [holdMenuOpen, resetHold]);

  const setTextareaNode = useCallback((node: HTMLTextAreaElement | null) => {
    innerTextareaRef.current = node;
    if (textareaRef) textareaRef.current = node;
  }, [textareaRef]);
  const setFormNode = useCallback((node: HTMLFormElement | null) => {
    if (formRef) formRef.current = node;
  }, [formRef]);

  // Auto-grow: collapse to content height, clamp to the max and scroll internally beyond it.
  useIsomorphicLayoutEffect(() => {
    const node = innerTextareaRef.current;
    if (!node) return;
    node.style.height = 'auto';
    const full = node.scrollHeight;
    node.style.height = `${Math.min(full, maxTextareaHeight)}px`;
    node.style.overflowY = full > maxTextareaHeight ? 'auto' : 'hidden';
  }, [value, maxTextareaHeight]);

  // Keep focus on the textarea so the mobile keyboard stays open while tapping actions.
  const keepFocus = useCallback((event: PointerEvent<HTMLButtonElement>) => event.preventDefault(), []);
  const actionPointerDown = keepFocusOnActions ? keepFocus : undefined;

  const deliverFiles = (files: File[], meta?: UnifiedComposerAttachMeta) => {
    if (onAttachFiles && files.length > 0) onAttachFiles(files, meta);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (canSend) onSend();
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.currentTarget.files;
    const meta = pendingPickMetaRef.current;
    pendingPickMetaRef.current = undefined;
    if (files && files.length > 0) deliverFiles(filterAcceptedFiles(files, attachAccept), meta);
    event.currentTarget.value = ''; // Allow re-picking the same file.
  };

  const handleCameraFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.currentTarget.files;
    if (files && files.length > 0) deliverFiles(filterAcceptedFiles(files, 'image/*'), { source: 'camera' });
    event.currentTarget.value = '';
  };

  /**
   * Opens a command's picker. Release paths pass `directSwipe: true`, which goes through
   * `showPicker()`: a refused activation throws NotAllowedError and reports false, instead of a
   * `click()` the browser drops silently. Trusted click handlers pass false for a plain `click()`.
   */
  const launchPickerInput = (command: UnifiedComposerAttachCommand, directSwipe: boolean): boolean => {
    if (!command.picker) return true;
    const userActivation = typeof navigator !== 'undefined'
      ? (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation ?? null
      : null;
    const camera = command.picker === 'camera';
    if (!camera) pendingPickMetaRef.current = command.picker === 'hd' ? { hd: true, source: 'hd' } : { hd: false, source: 'album' };
    const ok = triggerCameraInput(camera ? cameraInputRef.current : fileInputRef.current, { directSwipe, userActivation });
    if (!ok && !camera) pendingPickMetaRef.current = undefined;
    return ok;
  };

  // The picker opened from a later trusted event: close the menu and run the command's hook.
  const completeAttachCommand = (command: UnifiedComposerAttachCommand) => {
    resetHold(true);
    command.onSelect?.();
  };

  // Trusted click (the trailing click or a tap on a pinned item) always carries activation.
  const clickAttachCommand = (command: UnifiedComposerAttachCommand) => {
    if (command.disabled) return;
    launchPickerInput(command, false);
    completeAttachCommand(command);
  };

  /**
   * Runs a released command inside the releasing pointerup. Touch drags on iOS Safari, Android
   * Chrome and WebViews often refuse the picker there, so the menu stays up on the target while the
   * matching touchend retries once and the trailing trusted click (routed to the attach button by
   * pointer capture) opens it in `handleAttachClick`. If neither lands within 120ms the menu is
   * pinned for one plain tap. Returns true while the release is still pending.
   */
  const releaseAttachCommand = (command: UnifiedComposerAttachCommand, pointerType: string): boolean => {
    clearPendingDirectRetry();
    pendingReleaseCommandRef.current = undefined;
    if (command.disabled) return false;
    if (launchPickerInput(command, true)) {
      command.onSelect?.();
      return false;
    }
    pendingReleaseCommandRef.current = command;
    const controller = new AbortController();
    const cleanup = () => {
      clearTimeout(timer);
      controller.abort();
      if (pendingDirectRetryRef.current === cleanup) pendingDirectRetryRef.current = undefined;
    };
    const timer = setTimeout(() => {
      cleanup();
      if (pendingReleaseCommandRef.current !== command) return;
      pendingReleaseCommandRef.current = undefined;
      setHoldActiveId(command.id);
      setHoldMenuPinned(true);
    }, ATTACH_RELEASE_RETRY_MS);
    pendingDirectRetryRef.current = cleanup;
    if (pointerType !== 'mouse') {
      document.addEventListener('touchend', () => {
        if (pendingReleaseCommandRef.current !== command || document.hidden) return;
        if (launchPickerInput(command, true)) completeAttachCommand(command);
      }, { capture: true, once: true, signal: controller.signal });
    }
    return true;
  };

  const collectMenuItemRects = (): AttachMenuItemRect[] => {
    const rects: AttachMenuItemRect[] = [];
    for (const command of menuActionsRef.current ?? []) {
      const node = itemRefs.current.get(command.id);
      if (!node) continue;
      const box = node.getBoundingClientRect();
      rects.push({
        id: command.id, disabled: command.disabled, left: box.left, top: box.top, right: box.right, bottom: box.bottom,
      });
    }
    return rects;
  };

  const handleAttachPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    actionPointerDown?.(event);
    if (event.isPrimary && event.button === 0) {
      suppressNextClickUntilRef.current = 0;
      clearPendingDirectRetry();
    }
    if (!holdMenuEnabled) return;
    if (!event.isPrimary || event.button !== 0) return;
    // A released menu is still up (retrying or pinned): pressing the button again only dismisses it.
    if (holdMenuOpen && holdStateRef.current.phase === 'idle') {
      resetHold(true);
      return;
    }
    stopHoldTracking();
    const pointerId = event.pointerId;
    holdStateRef.current = beginAttachHold(pointerId, { x: event.clientX, y: event.clientY });
    // Route the whole gesture to the button so the trailing click (if any) lands where we can swallow it.
    try { event.currentTarget.setPointerCapture(pointerId); } catch { /* Capture is an optimisation only. */ }

    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null;
      const opened = openAttachHoldMenu(holdStateRef.current, pointerId);
      if (opened === holdStateRef.current) return;
      holdStateRef.current = opened;
      setHoldActiveId(null);
      setHoldMenuOpen(true);
      tryVibrate(10);
    }, ATTACH_HOLD_DELAY_MS);

    const onMove = (moveEvent: globalThis.PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const previous = holdStateRef.current;
      const rects = previous.phase === 'open' ? collectMenuItemRects() : [];
      const next = moveAttachHold(previous, pointerId, { x: moveEvent.clientX, y: moveEvent.clientY }, rects);
      if (next === previous) return;
      holdStateRef.current = next;
      if (next.phase === 'cancelled') {
        // Moved off before the menu opened: no menu. Keep listening so the release still swallows the click.
        if (holdTimerRef.current !== null) {
          clearTimeout(holdTimerRef.current);
          holdTimerRef.current = null;
        }
        return;
      }
      if (next.phase === 'open' && previous.phase === 'open' && next.activeId !== previous.activeId) {
        setHoldActiveId(next.activeId);
        if (next.activeId !== null) tryVibrate(6);
      }
    };
    const onUp = (upEvent: globalThis.PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      stopHoldTracking();
      // Re-hit-test at the release point: the finger may lift without a final pointermove, or while
      // the menu is still finishing its pop-in, so the last highlight can be stale.
      if (holdStateRef.current.phase === 'open') {
        holdStateRef.current = moveAttachHold(holdStateRef.current, pointerId,
          { x: upEvent.clientX, y: upEvent.clientY }, collectMenuItemRects());
      }
      const result = finishAttachHold(holdStateRef.current, pointerId);
      holdStateRef.current = result.state;
      // 'tap' leaves the native click untouched: the original single-click picker path.
      if (result.outcome === 'execute' || result.outcome === 'cancel') {
        suppressNextClickUntilRef.current = performance.now() + ATTACH_CLICK_SUPPRESS_MS;
      }
      const command = result.outcome === 'execute'
        ? menuActionsRef.current?.find(item => item.id === result.executedId)
        : undefined;
      if (command && releaseAttachCommand(command, upEvent.pointerType)) {
        // Refused on release: keep the target lit while the touchend / trailing click retries run.
        setHoldActiveId(command.id);
        return;
      }
      setHoldMenuOpen(false);
      setHoldActiveId(null);
    };
    const onCancel = (cancelEvent: globalThis.PointerEvent) => {
      if (cancelEvent.pointerId === pointerId) resetHold(true);
    };
    const onBlur = () => resetHold(true);
    const onKeyDown = (keyEvent: globalThis.KeyboardEvent) => {
      if (keyEvent.key === 'Escape') resetHold(true);
    };
    // Sliding up into the menu must never scroll the transcript behind it.
    const onTouchMove = (touchEvent: TouchEvent) => {
      if (holdStateRef.current.phase === 'open' && touchEvent.cancelable) touchEvent.preventDefault();
    };
    const onContextMenu = (menuEvent: Event) => {
      if (holdStateRef.current.phase !== 'idle') menuEvent.preventDefault();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('contextmenu', onContextMenu);
    holdDetachRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('contextmenu', onContextMenu);
    };
  };

  const handleAttachClick = (event: MouseEvent<HTMLButtonElement>) => {
    // The trusted click trailing a refused release (routed here by pointer capture) carries full
    // activation: it opens the pending picker before any click suppression applies.
    const pending = pendingReleaseCommandRef.current;
    if (pending) {
      clickAttachCommand(pending);
      return;
    }
    // Keyboard activation (detail 0) is never swallowed.
    if (event.detail !== 0 && performance.now() <= suppressNextClickUntilRef.current) {
      suppressNextClickUntilRef.current = 0;
      return;
    }
    if (holdMenuOpen) resetHold(false);
    clearPendingDirectRetry();
    pendingPickMetaRef.current = { source: 'album' };
    fileInputRef.current?.click();
  };

  const setMenuItemNode = (id: string) => (node: HTMLButtonElement | null) => {
    if (node) itemRefs.current.set(id, node);
    else itemRefs.current.delete(id);
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    onPasteCustom?.(event);
    if (event.defaultPrevented || !canAttach) return;
    const images = extractClipboardImageFiles(event.clipboardData);
    if (images.length === 0) return; // Plain-text paste proceeds untouched.
    event.preventDefault();
    deliverFiles(images, { source: 'paste' });
  };

  const acceptsDrop = (event: DragEvent<HTMLElement>) => Boolean(onAttachFiles) && !attachDisabled && !sending
    && canAcceptComposerDrop(event.dataTransfer, { disabled, readOnly, remainingSlots });

  const handleDragOver = (event: DragEvent<HTMLFormElement>) => {
    if (!acceptsDrop(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!dragOver) setDragOver(true);
  };
  const handleDragLeave = (event: DragEvent<HTMLFormElement>) => {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) return;
    setDragOver(false);
  };
  const handleDrop = (event: DragEvent<HTMLFormElement>) => {
    const accepted = acceptsDrop(event);
    if (!dragOver && !accepted) return;
    event.preventDefault();
    setDragOver(false);
    if (accepted) deliverFiles(filterAcceptedFiles(event.dataTransfer.files, attachAccept), { source: 'drop' });
  };

  return (
    <form
      ref={setFormNode}
      className={className ? `ucc ${className}` : 'ucc'}
      data-scene={scene}
      data-drag-over={dragOver ? 'true' : undefined}
      data-disabled={disabled || readOnly ? 'true' : undefined}
      autoComplete="off"
      onSubmit={handleSubmit}
      onDragEnter={handleDragOver}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      {...cleanDataAttrs(formDataAttrs)}
    >
      {popupSlot != null && <div className="ucc-popup-anchor">{popupSlot}</div>}
      {topSlot != null && <div className="ucc-top">{topSlot}</div>}

      {state.showPendingTray && (
        <div
          className="ucc-tray"
          data-composer-tray="true"
          role="list"
          aria-label={t('uccPendingTrayAria', { count: pendingImages.length, max: maxImages })}
        >
          {pendingImages.map(image => (
            <PendingThumb
              key={image.id}
              image={image}
              removeDisabled={sending || readOnly}
              onActionPointerDown={actionPointerDown}
            />
          ))}
          {trayExtra != null && <div className="ucc-tray__extra">{trayExtra}</div>}
        </div>
      )}

      <div className="ucc-row">
        {showAttach && (
          <>
            <div ref={attachWrapRef} className="ucc-attach-wrap" data-hold-menu-open={holdMenuOpen ? 'true' : undefined}>
              <button
                type="button"
                className="ucc-icon-btn ucc-attach"
                data-composer-action="attach"
                data-hold-menu={holdMenuEnabled ? 'available' : undefined}
                data-hold-menu-open={holdMenuOpen ? 'true' : undefined}
                aria-label={attachLabel}
                aria-haspopup={holdMenuEnabled ? 'menu' : undefined}
                aria-expanded={holdMenuEnabled ? holdMenuOpen : undefined}
                title={attachTitle ?? (remainingSlots > 0 ? attachLabel : t('uccMaxImagesTitle', { max: maxImages }))}
                disabled={!canAttach}
                onPointerDown={holdMenuEnabled ? handleAttachPointerDown : actionPointerDown}
                onContextMenu={holdMenuEnabled ? event => event.preventDefault() : undefined}
                onClick={handleAttachClick}
              >
                <ImagePlus size={22} strokeWidth={1.9} aria-hidden="true" />
              </button>
              {holdMenuOpen && attachMenuActions && (
                <div
                  className="ucc-attach-menu"
                  role="menu"
                  aria-label={t('uccAttachMenuAria')}
                  data-open="true"
                  data-pinned={holdMenuPinned ? 'true' : undefined}
                >
                  {/* Cue sits on top: the thumb covers the bottom of the menu while sliding. */}
                  <div className="ucc-attach-menu__cue" data-armed={holdActiveId !== null ? 'true' : undefined} aria-hidden="true">
                    {holdMenuPinned
                      ? t('uccAttachMenuPinnedCue', { label: attachMenuActions.find(command => command.id === holdActiveId)?.label ?? t('uccAttachMenuDefaultCmd') })
                      : holdActiveId !== null ? t('uccAttachMenuReleaseCue') : t('uccAttachMenuSlideCue')}
                  </div>
                  {attachMenuActions.map((command, index) => {
                    const Icon = attachCommandIcon(command);
                    const isHd = (command.icon ?? command.picker) === 'hd';
                    // Real buttons: while sliding, pointer capture keeps events on the attach button;
                    // once pinned (or if a trusted click lands here) onClick opens the picker directly.
                    return (
                      <button
                        key={command.id}
                        ref={setMenuItemNode(command.id)}
                        type="button"
                        role="menuitem"
                        className="ucc-attach-menu__item"
                        data-attach-command={command.id}
                        data-highlighted={holdActiveId === command.id ? 'true' : undefined}
                        data-disabled={command.disabled ? 'true' : undefined}
                        aria-disabled={command.disabled || undefined}
                        disabled={command.disabled}
                        style={{ '--ucc-attach-item-rise': attachMenuActions.length - 1 - index } as CSSProperties}
                        onPointerDown={actionPointerDown}
                        onClick={() => clickAttachCommand(command)}
                      >
                        <span className="ucc-attach-menu__icon" aria-hidden="true">
                          <Icon size={18} strokeWidth={2} />
                        </span>
                        <span className="ucc-attach-menu__text">
                          <span className="ucc-attach-menu__label">{command.label}</span>
                          {command.description && <span className="ucc-attach-menu__desc">{command.description}</span>}
                        </span>
                        {isHd && <span className="ucc-attach-menu__badge" aria-hidden="true">HD</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <input
              ref={fileInputRef} className="ucc-file-input" type="file" accept={attachAccept}
              multiple={remainingSlots > 1} tabIndex={-1} aria-hidden="true" hidden onChange={handleFileChange}
            />
            {hasCameraPicker && (
              <input
                ref={cameraInputRef} className="ucc-file-input" type="file" accept="image/*" capture="environment"
                tabIndex={-1} aria-hidden="true" hidden onChange={handleCameraFileChange}
              />
            )}
          </>
        )}

        <div className="ucc-field">
          <div className="ucc-input-wrap">
            {textareaOverlay}
            <textarea
              ref={setTextareaNode}
              className="ucc-input"
              rows={1}
              value={value}
              placeholder={placeholder}
              aria-label={ariaLabel ?? placeholder}
              maxLength={maxLength}
              autoComplete="off"
              disabled={disabled}
              readOnly={readOnly}
              onChange={event => onChange(event.currentTarget.value, event)}
              onKeyDown={onKeyDown}
              onFocus={onFocus ? () => onFocus() : undefined}
              onBlur={onBlur}
              onCompositionStart={onCompositionStart ? () => onCompositionStart() : undefined}
              onCompositionEnd={onCompositionEnd ? () => onCompositionEnd() : undefined}
              onPaste={handlePaste}
              {...inputAriaProps}
              {...cleanDataAttrs(inputDataAttrs)}
            />
          </div>
          {onMentionTrigger && (
            <button
              type="button" className="ucc-icon-btn ucc-mention" data-composer-action="mention"
              aria-label={mentionLabel} title={mentionLabel}
              disabled={mentionDisabled || disabled || readOnly}
              onPointerDown={actionPointerDown} onClick={onMentionTrigger}
            >
              <AtSign size={19} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
        </div>

        {onCancel && (
          <button type="button" className="ucc-cancel" data-composer-action="cancel"
            disabled={sending} onPointerDown={actionPointerDown} onClick={onCancel}>
            {cancelLabel}
          </button>
        )}

        <button
          type="submit" className="ucc-send" data-composer-action="send"
          data-send-visual-state={sendVisualState}
          aria-label={sendLabel} aria-busy={sendVisualState === 'sending' ? 'true' : undefined}
          title={sendTitle ?? sendLabel} disabled={!canSend} onPointerDown={actionPointerDown}
        >
          <span className="ucc-send__icon ucc-send__icon--arrow" aria-hidden="true">
            <SendHorizontal size={19} strokeWidth={2.2} />
          </span>
          <span className="ucc-send__icon ucc-send__icon--busy" aria-hidden="true">
            <span className="ucc-spinner" />
          </span>
        </button>
      </div>

      {footerSlot != null && <div className="ucc-footer">{footerSlot}</div>}

      {dragOver && (
        <div className="ucc-drop-hint" aria-hidden="true">
          <span><ImagePlus size={16} aria-hidden="true" />{t('uccDropHint')}</span>
        </div>
      )}
    </form>
  );
}

export default UnifiedChatComposer;
