import { useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { viewerGestureList, viewerShortcutList, type ViewerInput, type ViewerShortcut } from '../../lib/image-viewer-chrome.ts';
import { useFieldDeepMessages } from '../../i18n/field-deep.ts';
import { fieldDeepViewerGestures, fieldDeepViewerShortcuts } from '../../i18n/field-deep-helpers.ts';

type Props = {
  input: ViewerInput;
  open: boolean;
  onClose: () => void;
  mac?: boolean;
  /** False for a single image: switching rows are omitted. */
  multiple?: boolean;
};

function Rows({ items, keyboard }: { items: readonly ViewerShortcut[]; keyboard: boolean }) {
  return <dl className="field-image-viewer__help-list">
    {items.map(item => <div key={item.label} className="field-image-viewer__help-row">
      <dt>{item.keys.map(key => keyboard
        ? <kbd key={key}>{key}</kbd>
        : <span key={key} className="field-image-viewer__help-gesture">{key}</span>)}</dt>
      <dd>{item.label}</dd>
    </div>)}
  </dl>;
}

/** Non-modal help card inside the viewer dialog; other shortcuts keep working while it is open. */
export default function ViewerHelpPanel({ input, open, onClose, mac = false, multiple = true }: Props) {
  const { locale, t } = useFieldDeepMessages();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const dialog = panel.closest('dialog');
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      // Return focus to "?" (desktop) or "⋯" (touch) unless focus already moved elsewhere inside the viewer.
      const active = document.activeElement;
      if (dialog && active && dialog.contains(active) && !panel.contains(active)) return;
      const toggle = dialog?.querySelector<HTMLElement>('.field-image-viewer__help-toggle')
        ?? dialog?.querySelector<HTMLElement>('.field-image-viewer__more');
      if (toggle && !toggle.closest('[inert]')) toggle.focus({ preventScroll: true });
      else dialog?.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;
  const mouse = input === 'mouse';
  const rawShortcuts = locale === 'zh-CN' ? viewerShortcutList({ mac }) : fieldDeepViewerShortcuts(locale, mac);
  const shortcuts = rawShortcuts.filter(item => multiple || !item.keys.includes('←'));
  const gestures = locale === 'zh-CN' ? viewerGestureList(input, { multiple }) : fieldDeepViewerGestures(locale, input, multiple);
  return <div ref={panelRef} className="field-image-viewer__help" role="dialog" aria-label={t('viewerHelpLabel')} data-input={input}>
    <div className="field-image-viewer__help-head">
      <h2 className="field-image-viewer__help-title">{t('viewerHelpLabel')}</h2>
      <button ref={closeRef} type="button" className="field-image-viewer__button field-image-viewer__help-close"
        aria-label={t('viewerHelpCloseAria')} title={mouse ? t('viewerHelpCloseMouseTitle') : t('viewerHelpCloseAria')} onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
    {mouse && <section className="field-image-viewer__help-section" aria-label={t('viewerHelpSectionKeyboard')}>
      <h3 className="field-image-viewer__help-heading">{t('viewerHelpSectionKeyboard')}</h3>
      <Rows items={shortcuts} keyboard />
    </section>}
    <section className="field-image-viewer__help-section" aria-label={mouse ? t('viewerHelpSectionMouse') : t('viewerHelpSectionTouch')}>
      <h3 className="field-image-viewer__help-heading">{mouse ? t('viewerHelpSectionMouse') : t('viewerHelpSectionTouch')}</h3>
      <Rows items={gestures} keyboard={false} />
    </section>
  </div>;
}
