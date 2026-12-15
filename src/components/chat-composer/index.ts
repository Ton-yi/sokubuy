/**
 * Shared Telegram-style chat composer primitives for FieldChat, FieldTaskComments
 * and CustomerPortalChatPanel.
 */
export { UnifiedChatComposer } from './UnifiedChatComposer.tsx';
export type { UnifiedChatComposerProps, UnifiedComposerPendingImage } from './UnifiedChatComposer.tsx';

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
