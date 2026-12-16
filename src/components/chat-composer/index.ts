/**
 * Shared Telegram-style chat composer primitives for FieldChat, FieldTaskComments
 * and CustomerPortalChatPanel.
 */
export { UnifiedChatComposer } from './UnifiedChatComposer.tsx';
export type {
  UnifiedChatComposerProps,
  UnifiedComposerAttachCommand,
  UnifiedComposerAttachMeta,
  UnifiedComposerPendingImage,
} from './UnifiedChatComposer.tsx';

export {
  ATTACH_HOLD_DELAY_MS,
  ATTACH_HOLD_MOVE_TOLERANCE_PX,
  ATTACH_MENU_HIT_PAD_PX,
  INITIAL_ATTACH_HOLD_STATE,
  beginAttachHold,
  cancelAttachHold,
  finishAttachHold,
  hitTestAttachMenuItems,
  moveAttachHold,
  openAttachHoldMenu,
} from './attach-hold-menu.ts';
export type { AttachHoldFinishResult, AttachHoldState, AttachMenuItemRect } from './attach-hold-menu.ts';

export { useChatComposerViewport } from './useChatComposerViewport.ts';
export type { ChatComposerViewportState } from './useChatComposerViewport.ts';

export {
  canAcceptComposerDrop,
  computeComposerKeyboardOffset,
  evaluateUnifiedComposerState,
  extractClipboardImageFiles,
} from './chat-composer-state.ts';
export type {
  ClipboardLikeData,
  ClipboardLikeItem,
  ComposerKeyboardOffsetMetrics,
  ComposerSendVisualState,
  UnifiedComposerState,
  UnifiedComposerStateInput,
} from './chat-composer-state.ts';
