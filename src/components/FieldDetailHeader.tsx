import { FieldPriorityPill } from './FieldPriorityPill.tsx';
import type { DemandPriority } from '../domain/priority.ts';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ExternalLink, MoreHorizontal, X, type LucideIcon } from 'lucide-react';
import { normalizeBoothInfoUrl } from '../lib/booth-info-url.ts';
import { INLINE_DELETE_CONFIRM_TIMEOUT_MS, stepInlineConfirm } from '../lib/inline-confirm.ts';
import { computeDetailMenuItemMetrics, computeDetailMenuPopoverLayout } from '../lib/field-detail-menu-layout.ts';
import { useFieldMessages } from '../i18n/field.ts';
import './field-detail-sheet.css';

export type FieldDetailHeaderOptions = {
  subtitle: string;
  priority?: DemandPriority;
  subtitleEnd?: ReactNode;
  status?: ReactNode;
  titleCode?: string;
  titleCircleName?: string;
  titleHref?: string | null;
  onOpenTitleLink?: (url: string) => void;
  /** Focuses the map on this booth when the title's booth identity is tapped. */
  onLocateBooth?: () => void;
  actions: readonly {
    label: string;
    icon: LucideIcon;
    onSelect: (trigger: HTMLButtonElement) => void;
    disabled?: boolean;
    title?: string;
    confirmLabel?: string;
    tone?: 'danger';
  }[];
};

export function FieldDetailHeader({ title, titleId, subtitle, priority, subtitleEnd, anchorMenu, status, titleCode, titleCircleName, titleHref, onOpenTitleLink, onLocateBooth, actions, onClose, closeLabel }: FieldDetailHeaderOptions & {
  title: string; titleId: string; onClose: () => void; closeLabel: string; anchorMenu: boolean;
}) {
  const { t } = useFieldMessages();
  const [open, setOpen] = useState(false);
  const [armedAction, setArmedAction] = useState<string | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const items = useRef<HTMLDivElement>(null);

  function closeMenu() {
    setOpen(false);
    setArmedAction(null);
  }

  const armedTarget = armedAction ? actions.find(action => action.label === armedAction) : undefined;
  const armedValid = Boolean(armedTarget?.confirmLabel && !armedTarget.disabled);

  useEffect(() => {
    if (!open || !armedAction) return;
    if (!armedValid) {
      setArmedAction(null);
      return;
    }
    const timer = window.setTimeout(() => setArmedAction(null), INLINE_DELETE_CONFIRM_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [open, armedAction, armedValid]);
  useLayoutEffect(() => {
    const popup = items.current;
    const button = trigger.current;
    if (!open || !popup || !button) return;
    const sheet = button.closest<HTMLElement>('.field-sheet');
    if (anchorMenu) popup.showPopover?.();
    function position() {
      if (!popup || !button) return;
      const anchor = button.getBoundingClientRect();
      const viewport = window.visualViewport;
      const vp = {
        offsetTop: viewport?.offsetTop ?? 0,
        offsetLeft: viewport?.offsetLeft ?? 0,
        width: viewport?.width ?? window.innerWidth,
        height: viewport?.height ?? window.innerHeight,
      };
      const margin = 8;
      const gap = 4;
      const above = Math.max(0, anchor.top - (vp.offsetTop + margin) - gap);
      const below = Math.max(0, (vp.offsetTop + vp.height - margin) - anchor.bottom - gap);
      const availableHeight = anchorMenu ? Math.max(44, Math.floor(Math.max(above, below))) : Math.max(44, Math.floor(below));
      const metrics = computeDetailMenuItemMetrics(availableHeight, actions.length);
      popup.style.setProperty('--field-detail-menu-item-height', `${metrics.itemHeight}px`);
      popup.style.setProperty('--field-detail-menu-pad-y', `${metrics.padY}px`);
      popup.style.setProperty('--field-detail-menu-container-pad', `${metrics.containerPad}px`);
      popup.style.setProperty('--field-detail-menu-font-size', `${metrics.fontSize}px`);
      popup.style.setProperty('--field-detail-menu-icon-size', `${metrics.iconSize}px`);
      popup.style.overflowY = metrics.needsScroll ? 'auto' : 'hidden';

      if (!anchorMenu) {
        popup.style.maxHeight = `${availableHeight}px`;
        return;
      }
      const layout = computeDetailMenuPopoverLayout({
        anchor: { top: anchor.top, bottom: anchor.bottom, left: anchor.left, right: anchor.right },
        viewport: vp,
        popupWidth: popup.offsetWidth,
        popupContentHeight: popup.scrollHeight || popup.offsetHeight,
      });
      popup.dataset.placement = layout.placement;
      popup.style.maxHeight = `${layout.maxHeight}px`;
      popup.style.left = `${layout.left}px`;
      popup.style.top = `${layout.top}px`;
      popup.style.right = 'auto';
      popup.style.bottom = 'auto';
    }
    position();
    // A drawer in motion translates a fixed-height box. ResizeObserver
    // alone won't report the button's changing position during those frames.
    const motion = new MutationObserver(position);
    const observer = new ResizeObserver(position);
    if (sheet) {
      observer.observe(sheet);
      motion.observe(sheet, { attributes: true, attributeFilter: ['style', 'data-map-level'] });
    }
    observer.observe(popup);
    window.addEventListener('resize', position);
    window.visualViewport?.addEventListener('resize', position);
    return () => {
      motion.disconnect();
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('resize', position);
      if (anchorMenu && popup.isConnected && popup.hasAttribute('popover')) popup.hidePopover?.();
      // The same element becomes an in-flow, trigger-relative menu at high.
      delete popup.dataset.placement;
      for (const property of [
        'left', 'top', 'right', 'bottom', 'max-height', 'overflow-y',
        '--field-detail-menu-item-height', '--field-detail-menu-pad-y', '--field-detail-menu-container-pad',
        '--field-detail-menu-font-size', '--field-detail-menu-icon-size',
      ]) popup.style.removeProperty(property);
    };
  }, [open, anchorMenu, actions.length]);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) closeMenu();
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  const circleName = titleCircleName?.trim();
  const boothCode = titleCode?.trim();
  const safeHref = normalizeBoothInfoUrl(titleHref);
  const hasTitleLink = Boolean(circleName && safeHref);
  // Booth code + circle name render as an anchor capsule followed by the name.
  // Without a circle name the caller's plain title remains the fallback.
  const structured = Boolean(circleName && (boothCode || safeHref));
  const code = boothCode && <>
    {onLocateBooth
      ? <button type="button" data-no-swipe className="field-detail-title-code"
        aria-label={t('detailLocateBoothAria', { code: boothCode })} title={t('detailLocateBoothTitle')}
        onPointerDown={event => event.stopPropagation()}
        onClick={event => {
          event.stopPropagation();
          onLocateBooth();
        }}>{boothCode}</button>
      : <span className="field-detail-title-code">{boothCode}</span>}
    {/* Keeps the accessible name identical to the plain "code · name" title. */}
    <span className="field-detail-title-sep"> · </span>
  </>;

  return <header className="field-booth-detail-header">
    <button type="button" data-no-swipe className="field-detail-header-close" onClick={onClose} aria-label={closeLabel}>
      <X size={18} />
    </button>
    {(subtitle || subtitleEnd) && <small className="field-detail-subtitle" title={subtitle}>
      <span>{subtitle}</span><FieldPriorityPill priority={priority} />{subtitleEnd}
    </small>}
    {status && <div className="field-detail-header-status" data-no-swipe>{status}</div>}
    <h2 id={titleId} title={title} data-has-link={hasTitleLink || undefined} data-structured={structured || undefined}>
      {hasTitleLink && safeHref ? <>
        {code}
        <a href={safeHref} target="_blank" rel="noopener noreferrer" data-no-swipe className="field-detail-circle-link"
          onPointerDown={event => event.stopPropagation()}
          onClick={event => {
            event.stopPropagation();
            if (onOpenTitleLink) {
              event.preventDefault();
              onOpenTitleLink(safeHref);
            }
          }}>
          <span className="field-detail-circle-link-text">{circleName}</span>
          <span className="field-detail-circle-link-icon" aria-hidden="true"><ExternalLink size={13} /></span>
        </a>
      </> : structured ? <>
        {code}
        <span className="field-detail-title-name">{circleName}</span>
      </> : onLocateBooth ? <button type="button" data-no-swipe className="field-detail-title-locate"
        aria-label={t('detailLocateBoothAria', { code: title })} title={t('detailLocateBoothTitle')}
        onPointerDown={event => event.stopPropagation()}
        onClick={event => {
          event.stopPropagation();
          onLocateBooth();
        }}>{title}</button> : title}
    </h2>
    {actions.length > 0 && <div className="field-detail-menu" ref={menu} data-no-swipe
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) closeMenu(); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          closeMenu();
          trigger.current?.focus();
        }
      }}>
      <button type="button" ref={trigger} className="field-detail-more" aria-label={t('detailMoreActionsAria')}
        aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => {
          setArmedAction(null);
          setOpen(previous => !previous);
        }}>
        <MoreHorizontal size={18} />
      </button>
      {open && <div id={menuId} ref={items} popover={anchorMenu ? 'manual' : undefined} className="field-detail-menu-items" role="group" aria-label={t('detailMoreActionsAria')}>
        {actions.map(({ label, icon: Icon, onSelect, disabled, title, confirmLabel, tone }) => {
          const armed = Boolean(confirmLabel && armedAction === label);
          return <button type="button" key={label} disabled={disabled} title={title}
            data-tone={tone}
            data-confirm-armed={armed ? 'true' : undefined}
            onBlur={() => { if (armed) setArmedAction(null); }}
            onClick={() => {
              if (confirmLabel) {
                const step = stepInlineConfirm(armed, Boolean(disabled));
                if (!step.execute) {
                  setArmedAction(step.nextArmed ? label : null);
                  return;
                }
              }
              closeMenu();
              if (trigger.current) {
                trigger.current.focus({ preventScroll: true });
                onSelect(trigger.current);
              }
            }}><Icon size={17} aria-hidden="true" />{armed ? confirmLabel : label}</button>;
        })}
      </div>}
    </div>}
  </header>;
}
