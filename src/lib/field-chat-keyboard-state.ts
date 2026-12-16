import type { FieldTab } from './field-preferences.ts';
import { fieldCompactViewport } from './field-viewport.ts';

export type ChatKeyboardPhase = 'closed' | 'open' | 'closing';

export type ChatKeyboardState = {
  visible: boolean;
  phase: ChatKeyboardPhase;
};

export const INITIAL_CHAT_KEYBOARD_STATE: ChatKeyboardState = {
  visible: false,
  phase: 'closed',
};

export type ChatKeyboardInput = {
  tab: FieldTab;
  hasSheet: boolean;
  chatInputFocused: boolean;
  viewportKeyboardVisible: boolean;
  viewportKeyboardReduced: boolean;
  navigationCovered: boolean;
  navigationOffset: number;
};

const KEYBOARD_REBOUND_TOLERANCE_PX = 2;

/**
 * Latches `chatKeyboardVisible` across the blur-to-visualViewport-rebound gap.
 * When the chat textarea loses focus, mobile browsers clear `document.activeElement`
 * on frame 0 while the software keyboard still occupies the screen for ~220–320ms.
 * Keeping `visible: true` (`phase: 'closing'`) until the viewport finishes rebounding
 * stops bottom navigation and chat padding from snapping early.
 */
export function resolveChatKeyboardState(
  previous: ChatKeyboardState,
  input: ChatKeyboardInput,
): ChatKeyboardState {
  if (input.tab !== 'chat' || input.hasSheet) {
    return INITIAL_CHAT_KEYBOARD_STATE;
  }

  const viewportStillShrunk = input.viewportKeyboardReduced
    || input.navigationCovered
    || input.navigationOffset > KEYBOARD_REBOUND_TOLERANCE_PX;

  if (input.chatInputFocused && (input.viewportKeyboardVisible || input.viewportKeyboardReduced)) {
    return { visible: true, phase: 'open' };
  }

  if (previous.visible && viewportStillShrunk) {
    return { visible: true, phase: 'closing' };
  }

  return INITIAL_CHAT_KEYBOARD_STATE;
}

/**
 * Prevents `data-compact-viewport` from flipping mid-keyboard-motion.
 * On normal portrait phones, opening the software keyboard shrinks `visualViewport.height`
 * below 460px; freezing `compactViewport` while a keyboard is opening/open/closing keeps
 * `--live-field-top-height` locked and eliminates topbar height-jump flash, while genuine
 * short landscape screens still enter compact mode at rest.
 */
export function resolveStableCompactViewport(input: {
  currentHeight: number;
  wasCompact: boolean;
  keyboardActive: boolean;
}): boolean {
  if (input.keyboardActive) return input.wasCompact;
  return fieldCompactViewport(input.currentHeight, input.wasCompact);
}
