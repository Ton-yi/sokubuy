import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ExternalLink, MoreHorizontal, X, type LucideIcon } from 'lucide-react';
import './field-detail-sheet.css';

export type FieldDetailHeaderOptions = {
  subtitle: string;
  subtitleEnd?: ReactNode;
  status?: ReactNode;
  titleCode?: string;
  titleCircleName?: string;
  titleHref?: string | null;
  onOpenTitleLink?: (url: string) => void;
  actions: readonly { label: string; icon: LucideIcon; onSelect: (trigger: HTMLButtonElement) => void; disabled?: boolean }[];
};

function safeHttpHref(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || !/^https?:\/\//i.test(trimmed) || /[\s\u0000-\u001f\u007f\\]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) return null;
    return trimmed;
  } catch {
    return null;
  }
}

export function FieldDetailHeader({ title, titleId, subtitle, subtitleEnd, anchorMenu, status, titleCode, titleCircleName, titleHref, onOpenTitleLink, actions, onClose, closeLabel }: FieldDetailHeaderOptions & {
  title: string; titleId: string; onClose: () => void; closeLabel: string; anchorMenu: boolean;
}) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const items = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const popup = items.current;
    const button = trigger.current;
    if (!open || !anchorMenu || !popup || !button) return;
    const sheet = button.closest<HTMLElement>('.field-sheet');
    popup.showPopover?.();
    function position() {
      if (!popup || !button) return;
      const anchor = button.getBoundingClientRect();
      const viewport = window.visualViewport;
      const top = (viewport?.offsetTop ?? 0) + 8;
      const bottom = (viewport ? viewport.offsetTop + viewport.height : window.innerHeight) - 8;
      const above = anchor.top - top - 4;
      const below = bottom - anchor.bottom - 4;
      const upward = above >= below;
      popup.style.maxHeight = Math.max(44, upward ? above : below) + 'px';
      popup.style.left = Math.max((viewport?.offsetLeft ?? 0) + 8, anchor.right - popup.offsetWidth) + 'px';
      popup.style.top = (upward ? Math.max(top, anchor.top - 4 - popup.offsetHeight) : anchor.bottom + 4) + 'px';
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
      if (popup.isConnected && popup.hasAttribute('popover')) popup.hidePopover?.();
      // The same element becomes an in-flow, trigger-relative menu at high.
      for (const property of ['left', 'top', 'max-height']) popup.style.removeProperty(property);
    };
  }, [open, anchorMenu]);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  const circleName = titleCircleName?.trim();
  const safeHref = safeHttpHref(titleHref);
  const hasTitleLink = Boolean(circleName && safeHref);

  return <header className="field-booth-detail-header">
    <button type="button" data-no-swipe className="field-detail-header-close" onClick={onClose} aria-label={closeLabel}>
      <X size={18} />
    </button>
    {(subtitle || subtitleEnd) && <small className="field-detail-subtitle" title={subtitle}>
      <span>{subtitle}</span>{subtitleEnd}
    </small>}
    {status && <div className="field-detail-header-status" data-no-swipe>{status}</div>}
    <h2 id={titleId} title={title} data-has-link={hasTitleLink || undefined}>
      {hasTitleLink && safeHref ? <>
        {titleCode && <span className="field-detail-title-code">{titleCode} · </span>}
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
          <ExternalLink size={14} aria-hidden="true" />
        </a>
      </> : title}
    </h2>
    {actions.length > 0 && <div className="field-detail-menu" ref={menu} data-no-swipe
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}>
      <button type="button" ref={trigger} className="field-detail-more" aria-label="更多操作"
        aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => setOpen(previous => !previous)}>
        <MoreHorizontal size={18} />
      </button>
      {open && <div id={menuId} ref={items} popover={anchorMenu ? 'manual' : undefined} className="field-detail-menu-items" role="group" aria-label="更多操作">
        {actions.map(({ label, icon: Icon, onSelect, disabled }) => <button type="button" key={label} disabled={disabled}
          onClick={() => {
            setOpen(false);
            if (trigger.current) {
              trigger.current.focus({ preventScroll: true });
              onSelect(trigger.current);
            }
          }}><Icon size={17} aria-hidden="true" />{label}</button>)}
      </div>}
    </div>}
  </header>;
}
