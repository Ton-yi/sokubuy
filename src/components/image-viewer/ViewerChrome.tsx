import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from 'react';
import { ChevronLeft, ChevronRight, HelpCircle, Minus, MoreHorizontal, Plus, RotateCw, X } from 'lucide-react';
import { formatViewerCounter, formatZoomPercent, isViewerZoomed, type ViewerEdge, type ViewerInput } from '../../lib/image-viewer-chrome.ts';

type Props = {
  visible: boolean;
  /** Zoomed: optional chrome (arrows, thumbnails) collapses. */
  compact: boolean;
  input: ViewerInput;
  title: string;
  index: number;
  total: number;
  zoomRatio: number;
  canTransform: boolean;
  helpOpen: boolean;
  menuOpen?: boolean;
  edge?: ViewerEdge | null;
  onClose: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onRotate: () => void;
  onMore: (anchor: HTMLElement) => void;
  onToggleHelp: () => void;
  containerProps?: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> };
  children?: ReactNode;
};

type ChromeButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & {
  label: string;
  /** Tooltip text; the shortcut hint is appended as "(key)". */
  hint: string;
  /** Displayed key, e.g. "←". */
  keyLabel?: string;
  /** `aria-keyshortcuts` value, e.g. "ArrowLeft". */
  shortcut?: string;
};

function ChromeButton({ label, hint, keyLabel, shortcut, className, children, ...rest }: ChromeButtonProps) {
  return <button type="button" {...rest} className={className ? `field-image-viewer__button ${className}` : 'field-image-viewer__button'}
    aria-label={label} title={keyLabel ? `${hint} (${keyLabel})` : hint} aria-keyshortcuts={shortcut}>
    {children}
  </button>;
}

export default function ViewerChrome({
  visible, compact, input, title, index, total, zoomRatio, canTransform, helpOpen, menuOpen = false, edge = null,
  onClose, onPrevious, onNext, onZoomIn, onZoomOut, onZoomReset, onRotate, onMore, onToggleHelp, containerProps, children,
}: Props) {
  const mouse = input === 'mouse';
  const icon = mouse ? 18 : 20;
  const counter = formatViewerCounter(index, total);
  const percent = formatZoomPercent(zoomRatio) || '100%';
  const zoomed = isViewerZoomed(zoomRatio);
  // The empty state ("no image") keeps only the close button.
  const viewing = index >= 0 && index < total;
  const hasPrevious = viewing && index > 0;
  const hasNext = viewing && index + 1 < total;

  const zoomOut = <ChromeButton label="缩小" hint="缩小" keyLabel="-" shortcut="-" disabled={!canTransform} onClick={onZoomOut}>
    <Minus size={icon} aria-hidden="true" />
  </ChromeButton>;
  const zoomIn = <ChromeButton label="放大" hint="放大" keyLabel="+" shortcut="Plus" disabled={!canTransform} onClick={onZoomIn}>
    <Plus size={icon} aria-hidden="true" />
  </ChromeButton>;
  // Doubles as the zoom readout; screen readers hear the level here instead of the transient badge.
  const reset = <ChromeButton label={`重置缩放，当前 ${percent}`} hint="重置缩放" keyLabel="0" shortcut="0"
    className="field-image-viewer__zoom-reset" disabled={!canTransform || !zoomed} onClick={onZoomReset}>
    {percent}
  </ChromeButton>;
  const rotate = <ChromeButton label="顺时针旋转图片 90°" hint="顺时针旋转 90°" keyLabel="R" shortcut="R"
    className="field-image-viewer__transform" disabled={!canTransform} onClick={onRotate}>
    <RotateCw size={icon} aria-hidden="true" />
  </ChromeButton>;
  const more = <ChromeButton label="更多操作" hint="更多操作" className="field-image-viewer__more"
    aria-haspopup="menu" aria-expanded={menuOpen} onClick={event => onMore(event.currentTarget)}>
    <MoreHorizontal size={icon} aria-hidden="true" />
  </ChromeButton>;

  return <div {...containerProps} className="field-image-viewer__chrome" data-chrome-visible={visible ? 'true' : 'false'}
    data-chrome-compact={compact || undefined} data-edge={edge ?? undefined} data-input={input} inert={!visible}>
    <header className="field-image-viewer__toolbar">
      <div className="field-image-viewer__island field-image-viewer__count" aria-live="polite" aria-atomic="true">
        {title && <span className="field-image-viewer__title">{title}</span>}
        {title && counter && <span className="field-image-viewer__separator" aria-hidden="true">·</span>}
        {counter && <span className="field-image-viewer__counter">{counter}</span>}
      </div>
      <div className="field-image-viewer__island field-image-viewer__corner">
        {mouse && viewing && <ChromeButton label="操作说明" hint="操作说明" keyLabel="?" shortcut="?" className="field-image-viewer__help-toggle"
          aria-expanded={helpOpen} onClick={onToggleHelp}>
          <HelpCircle size={icon} aria-hidden="true" />
        </ChromeButton>}
        <ChromeButton label="退出图片阅览器" hint="退出" keyLabel="Esc" shortcut="Escape" onClick={onClose}>
          <X size={icon} aria-hidden="true" />
        </ChromeButton>
      </div>
    </header>
    {hasPrevious && <ChromeButton label="上一张图片" hint="上一张" keyLabel="←" shortcut="ArrowLeft"
      className="field-image-viewer__arrow field-image-viewer__prev" data-chrome-optional="" onClick={onPrevious}>
      <ChevronLeft size={mouse ? 24 : 22} aria-hidden="true" />
    </ChromeButton>}
    {hasNext && <ChromeButton label="下一张图片" hint="下一张" keyLabel="→" shortcut="ArrowRight"
      className="field-image-viewer__arrow field-image-viewer__next" data-chrome-optional="" onClick={onNext}>
      <ChevronRight size={mouse ? 24 : 22} aria-hidden="true" />
    </ChromeButton>}
    {viewing && <div className="field-image-viewer__island field-image-viewer__actions" role="group" aria-label="缩放与旋转">
      {mouse ? <>
        {zoomOut}{reset}{zoomIn}
        <span className="field-image-viewer__divider" aria-hidden="true" />
        {rotate}{more}
      </> : <>
        {rotate}{zoomed && reset}{more}
      </>}
    </div>}
    {children}
  </div>;
}
