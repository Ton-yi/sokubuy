import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from 'react';
import { ChevronLeft, ChevronRight, HelpCircle, Minus, MoreHorizontal, Plus, RotateCw, X } from 'lucide-react';
import { formatViewerCounter, formatZoomPercent, isViewerZoomed, type ViewerEdge, type ViewerInput } from '../../lib/image-viewer-chrome.ts';
import { useFieldDeepMessages } from '../../i18n/field-deep.ts';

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
  const { t } = useFieldDeepMessages();
  const mouse = input === 'mouse';
  const icon = mouse ? 18 : 20;
  const counter = formatViewerCounter(index, total);
  const percent = formatZoomPercent(zoomRatio) || '100%';
  const zoomed = isViewerZoomed(zoomRatio);
  // The empty state ("no image") keeps only the close button.
  const viewing = index >= 0 && index < total;
  const hasPrevious = viewing && index > 0;
  const hasNext = viewing && index + 1 < total;

  const zoomOut = <ChromeButton label={t('viewerZoomOut')} hint={t('viewerZoomOut')} keyLabel="-" shortcut="-" disabled={!canTransform} onClick={onZoomOut}>
    <Minus size={icon} aria-hidden="true" />
  </ChromeButton>;
  const zoomIn = <ChromeButton label={t('viewerZoomIn')} hint={t('viewerZoomIn')} keyLabel="+" shortcut="Plus" disabled={!canTransform} onClick={onZoomIn}>
    <Plus size={icon} aria-hidden="true" />
  </ChromeButton>;
  // Doubles as the zoom readout; screen readers hear the level here instead of the transient badge.
  const reset = <ChromeButton label={t('viewerZoomResetAria', { percent })} hint={t('viewerZoomResetHint')} keyLabel="0" shortcut="0"
    className="field-image-viewer__zoom-reset" disabled={!canTransform || !zoomed} onClick={onZoomReset}>
    {percent}
  </ChromeButton>;
  const rotate = <ChromeButton label={t('viewerRotateAria')} hint={t('viewerRotateHint')} keyLabel="R" shortcut="R"
    className="field-image-viewer__transform" disabled={!canTransform} onClick={onRotate}>
    <RotateCw size={icon} aria-hidden="true" />
  </ChromeButton>;
  const more = <ChromeButton label={t('viewerMoreActions')} hint={t('viewerMoreActions')} className="field-image-viewer__more"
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
        {mouse && viewing && <ChromeButton label={t('viewerHelpLabel')} hint={t('viewerHelpLabel')} keyLabel="?" shortcut="?" className="field-image-viewer__help-toggle"
          aria-expanded={helpOpen} onClick={onToggleHelp}>
          <HelpCircle size={icon} aria-hidden="true" />
        </ChromeButton>}
        <ChromeButton label={t('viewerExitAria')} hint={t('viewerExitHint')} keyLabel="Esc" shortcut="Escape" onClick={onClose}>
          <X size={icon} aria-hidden="true" />
        </ChromeButton>
      </div>
    </header>
    {hasPrevious && <ChromeButton label={t('viewerPrevAria')} hint={t('viewerPrevHint')} keyLabel="←" shortcut="ArrowLeft"
      className="field-image-viewer__arrow field-image-viewer__prev" data-chrome-optional="" onClick={onPrevious}>
      <ChevronLeft size={mouse ? 24 : 22} aria-hidden="true" />
    </ChromeButton>}
    {hasNext && <ChromeButton label={t('viewerNextAria')} hint={t('viewerNextHint')} keyLabel="→" shortcut="ArrowRight"
      className="field-image-viewer__arrow field-image-viewer__next" data-chrome-optional="" onClick={onNext}>
      <ChevronRight size={mouse ? 24 : 22} aria-hidden="true" />
    </ChromeButton>}
    {viewing && <div className="field-image-viewer__island field-image-viewer__actions" role="group" aria-label={t('viewerActionsGroupAria')}>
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
