import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { Copy, Download, HelpCircle, Link2 } from 'lucide-react';
import { clampImageContextMenuPosition } from '../../lib/field-image-clipboard.ts';
import type { ViewerInput } from '../../lib/image-viewer-chrome.ts';

/** `x`/`y`: pointer position, or the anchor button's right/top edge when `anchor` is 'button'. */
export type ViewerMenu = { imageId: string; x: number; y: number; anchor?: 'pointer' | 'button' };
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

export default function ViewerContextMenu({
  menu, menuRef, input = 'mouse', canCopyImage, canSaveImage = canCopyImage, canCopyUrl,
  onCopyImage, onSaveImage, onCopyUrl, onOpenHelp, onDismiss,
}: Props) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const touch = input === 'touch';

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element) return;
    const { width, height } = element.getBoundingClientRect();
    const point = menu.anchor === 'button'
      ? { x: menu.x - width, y: menu.y - height - BUTTON_GAP_PX }
      : { x: menu.x, y: menu.y };
    const position = clampImageContextMenuPosition(point, { width, height },
      { width: window.innerWidth, height: window.innerHeight });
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

  return <div ref={menuRef} className="field-image-viewer__context-menu" role="menu" aria-label="图片操作" tabIndex={-1}
    onKeyDown={keyDown} onContextMenu={event => event.preventDefault()}>
    {touch ? <button type="button" role="menuitem" tabIndex={-1} className="field-image-viewer__menu-item"
      disabled={!canSaveImage} onClick={onSaveImage}>
      <Download size={16} strokeWidth={1.9} aria-hidden="true" /><span>保存到手机相册</span>
    </button> : <button type="button" role="menuitem" tabIndex={-1} className="field-image-viewer__menu-item"
      disabled={!canCopyImage} onClick={onCopyImage}>
      <Copy size={16} strokeWidth={1.9} aria-hidden="true" /><span>复制图片</span>
    </button>}
    <button type="button" role="menuitem" tabIndex={-1} className="field-image-viewer__menu-item"
      disabled={!canCopyUrl} onClick={onCopyUrl}>
      <Link2 size={16} strokeWidth={1.9} aria-hidden="true" /><span>复制图片 URL</span>
    </button>
    {touch && <>
      <div className="field-image-viewer__menu-separator" role="separator" />
      <button type="button" role="menuitem" tabIndex={-1} className="field-image-viewer__menu-item" onClick={onOpenHelp}>
        <HelpCircle size={16} strokeWidth={1.9} aria-hidden="true" /><span>操作说明</span>
      </button>
    </>}
  </div>;
}
