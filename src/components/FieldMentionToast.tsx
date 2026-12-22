import { useNoticeTimeout } from './useNoticeTimeout.ts';
import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { AtSign, X, type LucideIcon } from 'lucide-react';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';

export default function FieldMentionToast({ body, sender, title, more, persistent, manualDismiss, dismissLabel, icon: Icon = AtSign, tone = 'default', onOpen, onDismiss }: {
  body: string; sender?: string; title?: string; more: number; onOpen: () => void; onDismiss: () => void;
  persistent?: boolean; manualDismiss?: boolean; dismissLabel?: string; icon?: LucideIcon;
  /** `offline` keeps the same shell/animation/swipe but lets CSS apply the danger accent and 2-line wrap. */
  tone?: 'default' | 'offline';
}) {
  const { t } = useFieldDeepMessages();
  useNoticeTimeout(manualDismiss ? undefined : true, onDismiss);
  const drag = useRef<{ id: number; x: number; y: number; axis?: 'x' | 'y' }>(undefined);
  const suppress = useRef(false);
  const [offset, setOffset] = useState<{ x: number; y: number }>();

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    const x = event.clientX - active.x;
    const y = event.clientY - active.y;
    if (!active.axis) {
      if (Math.max(Math.abs(x), Math.abs(y)) < 8) return;
      active.axis = Math.abs(x) >= Math.abs(y) ? 'x' : 'y';
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* The touch can already have ended. */ }
    }
    suppress.current = true;
    setOffset(active.axis === 'x' ? { x, y: 0 } : { x: 0, y: Math.min(y, 0) });
  }

  function finish(event: PointerEvent<HTMLDivElement>, cancelled = false) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    drag.current = undefined;
    setOffset(undefined);
    const distance = active.axis === 'x' ? Math.abs(event.clientX - active.x) : active.y - event.clientY;
    if (!cancelled && active.axis && distance >= 40) onDismiss();
  }

  return <div className="live-field-mention" data-dragging={Boolean(offset)} data-persistent={persistent || undefined}
    data-tone={tone !== 'default' ? tone : undefined}
    style={offset && { '--mention-x': `${offset.x}px`, '--mention-y': `${offset.y}px` } as CSSProperties}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      suppress.current = false;
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }} onPointerMove={move} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)}
    onLostPointerCapture={event => finish(event, true)} onPointerLeave={event => {
      if (!drag.current?.axis) finish(event, true);
    }} onClickCapture={event => {
      if (!suppress.current || event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
    }}>
    <Icon size={18} aria-hidden="true" />
    <button type="button" className="live-field-mention-content" onClick={onOpen}>
      <strong role="status">{title ?? (sender ? t('mentionToastSenderTitle', { sender }) : t('mentionToastDefaultTitle'))}{more > 0 && t('mentionToastMoreSuffix', { count: more })}</strong>
      <span>{body}</span>
    </button>
    <button type="button" className="live-field-mention-dismiss" aria-label={dismissLabel ?? (title ? t('mentionToastDismissTask') : t('mentionToastDismissMention'))} onClick={onDismiss}><X size={17} /></button>
  </div>;
}
