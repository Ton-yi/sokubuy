import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { type LucideIcon } from 'lucide-react';
import './field-detail-sheet.css';

export type FieldDetailHeaderOptions = {
  subtitle: string;
  status?: ReactNode;
  actions: readonly { label: string; icon: LucideIcon; onSelect: (trigger: HTMLButtonElement) => void; disabled?: boolean }[];
};

export function FieldDetailHeader({ title, titleId, subtitle, status, actions, onClose, closeLabel }: FieldDetailHeaderOptions & {
  title: string; titleId: string; onClose: () => void; closeLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  return <header className="field-booth-detail-header">
    <button type="button" data-no-swipe className="field-detail-header-close" onClick={onClose} aria-label={closeLabel}>
      <img src="/icons/field-detail-close.svg" alt="" />
    </button>
    {subtitle && <small className="field-detail-subtitle" title={subtitle}>{subtitle}</small>}
    {status && <div className="field-detail-header-status" data-no-swipe>{status}</div>}
    <h2 id={titleId} title={title}>{title}</h2>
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
        <img src="/icons/field-detail-menu.svg" alt="" />
      </button>
      {open && <div id={menuId} className="field-detail-menu-items" role="group" aria-label="更多操作">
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
