import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  ChangeEvent, ClipboardEvent, DragEvent, FocusEvent, FormEvent, KeyboardEvent, PointerEvent, ReactNode, RefObject,
} from 'react';
import { AtSign, Image as ImageIcon, ImagePlus, SendHorizontal, TriangleAlert, X } from 'lucide-react';
import {
  canAcceptComposerDrop,
  evaluateUnifiedComposerState,
  extractClipboardImageFiles,
  type ComposerSendVisualState,
} from './chat-composer-state.ts';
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
  onAttachFiles?: (files: File[]) => void;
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

function PendingThumb({ image, removeDisabled, onActionPointerDown }: {
  image: UnifiedComposerPendingImage;
  removeDisabled: boolean;
  onActionPointerDown?: (event: PointerEvent<HTMLButtonElement>) => void;
}) {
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
      {image.hd && <span className="ucc-thumb__hd" aria-label="高清原图">HD</span>}
      {state === 'uploading' && (
        <span className="ucc-thumb__status" role="status" aria-label={`${image.label} 上传中`}>
          <span className="ucc-spinner ucc-spinner--sm" aria-hidden="true" />
        </span>
      )}
      {state === 'error' && (
        <span className="ucc-thumb__status ucc-thumb__status--error" role="img" aria-label={`${image.label} 上传失败`}>
          <TriangleAlert size={16} aria-hidden="true" />
        </span>
      )}
      <button
        type="button" className="ucc-thumb__remove" aria-label={`移除 ${image.label}`} title="移除"
        disabled={removeDisabled} onPointerDown={onActionPointerDown} onClick={image.onRemove}
      >
        <X size={12} strokeWidth={2.6} aria-hidden="true" />
      </button>
    </div>
  );
}

export function UnifiedChatComposer(props: UnifiedChatComposerProps) {
  const {
    value, onChange, onSend, placeholder, ariaLabel, maxLength,
    pendingImages = [], maxImages = 3, onAttachFiles,
    attachAccept = 'image/*', attachLabel = '添加图片', attachTitle, attachDisabled = false,
    sending = false, uploading = false, disabled = false, readOnly = false, canSendOverride,
    sendLabel = '发送', sendTitle,
    onMentionTrigger, mentionDisabled = false, mentionLabel = '提及成员或展厅',
    onCancel, cancelLabel = '取消',
    topSlot, trayExtra, popupSlot, textareaOverlay, footerSlot,
    formRef, textareaRef, keepFocusOnActions = false,
    onKeyDown, onFocus, onBlur, onCompositionStart, onCompositionEnd, onPasteCustom,
    inputDataAttrs, inputAriaProps, formDataAttrs,
    maxTextareaHeight = 120, className, scene = 'expressive',
  } = props;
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
  const [dragOver, setDragOver] = useState(false);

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

  const deliverFiles = (files: File[]) => {
    if (onAttachFiles && files.length > 0) onAttachFiles(files);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (canSend) onSend();
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.currentTarget.files;
    if (files && files.length > 0) deliverFiles(filterAcceptedFiles(files, attachAccept));
    event.currentTarget.value = ''; // Allow re-picking the same file.
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    onPasteCustom?.(event);
    if (event.defaultPrevented || !canAttach) return;
    const images = extractClipboardImageFiles(event.clipboardData);
    if (images.length === 0) return; // Plain-text paste proceeds untouched.
    event.preventDefault();
    deliverFiles(images);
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
    if (accepted) deliverFiles(filterAcceptedFiles(event.dataTransfer.files, attachAccept));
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
          aria-label={`待发送图片 ${pendingImages.length}/${maxImages}`}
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
            <button
              type="button"
              className="ucc-icon-btn ucc-attach"
              data-composer-action="attach"
              aria-label={attachLabel}
              title={attachTitle ?? (remainingSlots > 0 ? attachLabel : `最多 ${maxImages} 张图片`)}
              disabled={!canAttach}
              onPointerDown={actionPointerDown}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus size={22} strokeWidth={1.9} aria-hidden="true" />
            </button>
            <input
              ref={fileInputRef} className="ucc-file-input" type="file" accept={attachAccept}
              multiple={remainingSlots > 1} tabIndex={-1} aria-hidden="true" hidden onChange={handleFileChange}
            />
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
          <span><ImagePlus size={16} aria-hidden="true" />松开即可添加图片</span>
        </div>
      )}
    </form>
  );
}

export default UnifiedChatComposer;
