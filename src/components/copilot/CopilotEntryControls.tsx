import { Sparkles } from 'lucide-react';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import './copilot-entry.css';

/** Apple keyboards open the assistant with ⌘K; every other platform uses Ctrl+K. */
export const isAppleKeyboard = typeof navigator !== 'undefined'
  && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);

const ARIA_SHORTCUT = isAppleKeyboard ? 'Meta+K' : 'Control+K';

export type CopilotFloatingTriggerProps = {
  open: boolean;
  visible: boolean;
  onOpen: () => void;
  shortcutLabel?: string;
};

/**
 * Desktop-only corner button that widens into a labelled pill on hover or keyboard focus.
 * CSS hides it below 860px and wherever a full-screen surface owns the corner.
 */
export function CopilotFloatingTrigger({ open, visible, onOpen, shortcutLabel }: CopilotFloatingTriggerProps) {
  const { t } = useWorkspaceMessages();
  if (!visible) return null;
  return (
    <button
      type="button"
      className="copilot-floating-trigger"
      data-ui-root=""
      data-ui-scene="crisp"
      data-drawer-open={open ? '' : undefined}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-keyshortcuts={ARIA_SHORTCUT}
      // Stays focusable from script while hidden, so the closing drawer can hand focus back.
      tabIndex={open ? -1 : undefined}
      onClick={onOpen}
    >
      <span className="copilot-floating-trigger__reveal">
        <span className="copilot-floating-trigger__label">{t('copilotFloatingLabel')}</span>
        <kbd aria-hidden="true">{shortcutLabel ?? (isAppleKeyboard ? '⌘K' : t('copilotFloatingShortcut'))}</kbd>
      </span>
      <span className="copilot-floating-trigger__icon"><Sparkles size={16} strokeWidth={1.75} aria-hidden="true" /></span>
    </button>
  );
}

export type CopilotSidebarTriggerProps = {
  open: boolean;
  desktopPinned: boolean;
  disabled?: boolean;
  onOpen: () => void;
};

/** Sidebar row placed directly before `.ws-sidebar-foot`: always shown on phones, on desktop only when pinned. */
export function CopilotSidebarTrigger({ open, desktopPinned, disabled = false, onOpen }: CopilotSidebarTriggerProps) {
  const { t } = useWorkspaceMessages();
  const label = t('copilotNavLabel');
  return (
    <button
      type="button"
      className="ws-nav-item ws-copilot-sidebar-btn"
      data-desktop-pinned={desktopPinned ? 'true' : 'false'}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-keyshortcuts={ARIA_SHORTCUT}
      disabled={disabled}
      title={label}
      onClick={onOpen}
    >
      <Sparkles size={16} aria-hidden="true" />
      <span className="ws-nav-item__label">{label}</span>
    </button>
  );
}
