import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { Copy, Download, HelpCircle, Link2 } from 'lucide-react';
import { clampImageContextMenuPosition } from '../../lib/field-image-clipboard.ts';
import type { ViewerInput } from '../../lib/image-viewer-chrome.ts';
import { useFieldDeepMessages } from '../../i18n/field-deep.ts';

/** `x`/`y`: pointer or anchor-button right/top in frame-local coordinates; `input` freezes the layout on open. */
export type ViewerMenu = { imageId: string; x: number; y: number; anchor?: 'pointer' | 'button'; input?: ViewerInput };
export type ViewerMenuDismissReason = 'escape' | 'tab' | 'resize';

type Props = {
  menu: ViewerMenu;
  menuRef: RefObject<HTMLDivElement | null>;
  input?: ViewerInput;
  canCopyImage: boolean;
  canSaveImage?: boolean;
  canCopyUrl: boolean;
  onCopyImage: () => void;
  onSaveImage?: () => void;
  onCopyUrl: () => void;
  onOpenHelp?: () => void;
  onDismiss: (reason: ViewerMenuDismissReason) => void;
};

const BUTTON_GAP_PX = 8;

/** Map a viewport coordinate into the viewer frame's local (possibly rotated) coordinate space. */
export function viewportPointToFrame(frame: HTMLElement | null, turn: number, clientX: number, clientY: number): { x: number; y: number } {
  if (!frame || !(frame.clientWidth > 0 && frame.clientHeight > 0)) return { x: clientX, y: clientY };
  const rect = frame.getBoundingClientRect();
  const dx = clientX - (rect.left + rect.width / 2);
  const dy = clientY - (rect.top + rect.height / 2);
  const hw = frame.clientWidth / 2;
  const hh = frame.clientHeight / 2;
  const t = ((turn % 4) + 4) % 4;
  if (t === 1) return { x: hw + dy, y: hh - dx };
  if (t === 2) return { x: hw - dx, y: hh - dy };
  if (t === 3) return { x: hw - dy, y: hh + dx };
  return { x: hw + dx, y: hh + dy };
}

/** Anchor button's top-right edge in frame-local coordinates across any orientation turn. */
export function anchorTopRightInFrame(frame: HTMLElement | null, turn: number, anchor: HTMLElement): { x: number; y: number } {
  const rect = anchor.getBoundingClientRect();
  const a = viewportPointToFrame(frame, turn, rect.left, rect.top);
  const b = viewportPointToFrame(frame, turn, rect.right, rect.bottom);
  return { x: Math.max(a.x, b.x), y: Math.min(a.y, b.y) };
}

export default function ViewerContextMenu({
  menu, menuRef, input = 'mouse', canCopyImage, canSaveImage = canCopyImage, canCopyUrl,
  onCopyImage, onSaveImage, onCopyUrl, onOpenHelp, onDismiss,
}: Props) {
  const { t } = useFieldDeepMessages();
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const touch = (menu.input ?? input) === 'touch';

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element) return;
    // Use offsetWidth/offsetHeight and offsetParent bounds so the menu stays upright and clamped inside a rotated frame.
    const width = element.offsetWidth || element.getBoundingClientRect().width;
    const height = element.offsetHeight || element.getBoundingClientRect().height;
    const parent = element.offsetParent instanceof HTMLElement ? element.offsetParent : null;
    const bounds = parent && parent.clientWidth > 0 && parent.clientHeight > 0
      ? { width: parent.clientWidth, height: parent.clientHeight }
      : { width: window.innerWidth, height: window.innerHeight };
    const point = menu.anchor === 'button'
      ? { x: menu.x - width, y: menu.y - height - BUTTON_GAP_PX }
      : { x: menu.x, y: menu.y };
    const position = clampImageContextMenuPosition(point, { width, height }, bounds);
    // Written before paint and outside React's style prop, so re-renders keep the clamped spot.
    element.style.left = `${position.x}px`;
    element.style.top = `${position.y}px`;
    element.dataset.placement = menu.anchor === 'button' ? 'above' : 'pointer';
    (element.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? element).focus({ preventScroll: true });
  }, [menu, menuRef]);

  useEffect(() => {
    const close = () => dismiss.current('resize');
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [menu]);

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])')];
    const position = items.findIndex(item => item === document.activeElement);
    let next: HTMLButtonElement | undefined;
    if (event.key === 'ArrowDown') next = items[position < 0 ? 0 : (position + 1) % items.length];
    else if (event.key === 'ArrowUp') next = position < 0 ? items.at(-1) : items[(position - 1 + items.length) % items.length];
    else if (event.key === 'Home') next = items[0];
    else if (event.key === 'End') next = items.at(-1);
    else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      onDismiss(event.key === 'Escape' ? 'escape' : 'tab');
      return;
    } else return;
    event.preventDefault();
    next?.focus({ preventScroll: true });
  }

  return <div ref={menuRef} className="field-image-viewer__context-menu" role="menu" aria-label={t('viewerMenuAria')} tabIndex={-1}
    onKeyDown={keyDown} onContextMenu={event => event.preventDefault()}>
    {touch ? <button type="button" role="menuitem" tabIndex={-1} className="field-image-viewer__menu-item"
      disabled={!canSaveImage} onClick={onSaveImage}>
      <Download size={16} strokeWidth={1.9} aria-hidden="true" /><span>{t('viewerMenuSaveAlbum')}</span>
    </button> : <button type="button" role="menuitem" tabIndex={-1} className="field-image-viewer__menu-item"
      disabled={!canCopyImage} onClick={onCopyImage}>
      <Copy size={16} strokeWidth={1.9} aria-hidden="true" /><span>{t('viewerMenuCopyImage')}</span>
    </button>}
    <button type="button" role="menuitem" tabIndex={-1} className="field-image-viewer__menu-item"
      disabled={!canCopyUrl} onClick={onCopyUrl}>
      <Link2 size={16} strokeWidth={1.9} aria-hidden="true" /><span>{t('viewerMenuCopyUrl')}</span>
    </button>
    {touch && <>
      <div className="field-image-viewer__menu-separator" role="separator" />
      <button type="button" role="menuitem" tabIndex={-1} className="field-image-viewer__menu-item" onClick={onOpenHelp}>
        <HelpCircle size={16} strokeWidth={1.9} aria-hidden="true" /><span>{t('viewerHelpLabel')}</span>
      </button>
    </>}
  </div>;
}
