import { Smartphone, X } from 'lucide-react';
import { useSmartRouteCopy } from './smart-route-i18n.ts';
import './smart-route-collab.css';

export interface LiveCollabSyncBadgeProps {
  active: boolean;
  /** Set briefly while remote updates are arriving; the dot is steady otherwise. */
  pulsing?: boolean;
  senderName?: string;
  /** Single-line pill without the "saves only on Save" hint. */
  compact?: boolean;
  onDismiss?: () => void;
}

export function LiveCollabSyncBadge({
  active, pulsing = false, senderName, compact = false, onDismiss,
}: LiveCollabSyncBadgeProps) {
  const { sr } = useSmartRouteCopy();
  if (!active) return null;

  const sender = senderName?.trim();

  return (
    <div
      className="srp-collab-badge"
      data-pulsing={pulsing || undefined}
      data-compact={compact || undefined}
    >
      <span className="srp-collab-dot" aria-hidden="true" />
      <Smartphone className="srp-collab-icon" size={14} aria-hidden="true" />
      <span className="srp-collab-copy" role="status" aria-live="polite">
        <span className="srp-collab-label">
          <strong>{sr('collabBadgeLabel')}</strong>
          {sender && <span className="srp-collab-sender">· {sender}</span>}
        </span>
        {!compact && <small className="srp-collab-hint">{sr('collabBadgeHint')}</small>}
      </span>
      {onDismiss && (
        <button
          type="button"
          className="srp-collab-dismiss"
          aria-label={sr('closeBtn')}
          title={sr('closeBtn')}
          onClick={onDismiss}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
