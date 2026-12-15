/**
 * Pure state contract and virtual-keyboard geometry helpers shared across
 * FieldChat, FieldTaskComments, and CustomerPortalChatPanel.
 */

export type ComposerSendVisualState = 'idle' | 'ready' | 'sending';

export type UnifiedComposerStateInput = {
  text: string;
  pendingImageCount: number;
  maxImages: number;
  sending: boolean;
  uploading: boolean;
  disabled: boolean;
  readOnly: boolean;
};

export type UnifiedComposerState = {
  canSend: boolean;
  sendVisualState: ComposerSendVisualState;
  canAttachMore: boolean;
  showPendingTray: boolean;
};

export function evaluateUnifiedComposerState(input: UnifiedComposerStateInput): UnifiedComposerState {
  const {
    text,
    pendingImageCount,
    maxImages,
    sending,
    uploading,
    disabled,
    readOnly,
  } = input;
  const safePending = Math.max(0, pendingImageCount);
  const safeMax = Math.max(0, maxImages);
  const blocked = disabled || readOnly;
  const busy = sending || uploading;
  const hasContent = text.trim().length > 0 || safePending > 0;
  const canSend = !blocked && !busy && hasContent;
  const sendVisualState: ComposerSendVisualState = busy
    ? 'sending'
    : blocked
      ? 'idle'
      : hasContent
        ? 'ready'
        : 'idle';
  const canAttachMore = !blocked && !sending && safePending < safeMax;
  const showPendingTray = safePending > 0;
  return { canSend, sendVisualState, canAttachMore, showPendingTray };
}

export type ClipboardLikeItem = {
  kind: string;
  type: string;
  getAsFile: () => File | null;
};

export type ClipboardLikeData = {
  items?: ArrayLike<ClipboardLikeItem> | null;
  files?: ArrayLike<File> | null;
};

/**
 * Extracts image files from a paste clipboard payload without interfering with
 * plain-text pastes.
 */
export function extractClipboardImageFiles(clipboardData: ClipboardLikeData | null | undefined): File[] {
  if (!clipboardData) return [];
  const fromItems: File[] = [];
  const items = clipboardData.items;
  if (items && items.length > 0) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || item.kind !== 'file' || !item.type.toLowerCase().startsWith('image/')) continue;
      const file = item.getAsFile();
      if (file) fromItems.push(file);
    }
  }
  if (fromItems.length > 0) return fromItems;

  const fromFiles: File[] = [];
  const files = clipboardData.files;
  if (files && files.length > 0) {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file && file.type.toLowerCase().startsWith('image/')) fromFiles.push(file);
    }
  }
  return fromFiles;
}

export function canAcceptComposerDrop(
  dataTransfer: { types?: ArrayLike<string> | null } | null | undefined,
  options: { disabled?: boolean; readOnly?: boolean; remainingSlots: number },
): boolean {
  if (options.disabled || options.readOnly || options.remainingSlots <= 0) return false;
  const types = dataTransfer?.types;
  if (!types || types.length === 0) return false;
  for (let i = 0; i < types.length; i++) {
    if (types[i] === 'Files') return true;
  }
  return false;
}

export type ComposerKeyboardOffsetMetrics = {
  layoutHeight: number;
  viewportHeight: number;
  offsetTop: number;
  scale: number;
  editing: boolean;
};

/**
 * Computes the virtual keyboard lift offset from `window.visualViewport` metrics.
 * Always clamped >= 0 to prevent negative rubber-band overshoot / iOS Safari jitter,
 * and ignores small browser toolbar shifts or pinch-zoomed viewports.
 */
export function computeComposerKeyboardOffset(metrics: ComposerKeyboardOffsetMetrics): number {
  const { layoutHeight, viewportHeight, offsetTop, scale, editing } = metrics;
  if (!editing) return 0;
  if (
    !Number.isFinite(layoutHeight)
    || !Number.isFinite(viewportHeight)
    || !Number.isFinite(offsetTop)
    || !Number.isFinite(scale)
    || layoutHeight <= 0
    || viewportHeight <= 0
    || scale <= 0
  ) {
    return 0;
  }
  if (Math.abs(scale - 1) > 0.01) return 0;
  const heightLoss = layoutHeight - viewportHeight * scale;
  const threshold = Math.max(96, layoutHeight * 0.15);
  if (heightLoss < threshold) return 0;
  return Math.max(0, Math.round(layoutHeight - viewportHeight - offsetTop));
}
