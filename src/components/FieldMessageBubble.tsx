import { useEffect, useState, type ReactNode } from 'react';
import { formatFieldMessageTime, jstCalendarDayKey, msUntilNextJstMidnight } from '../lib/field-message-time.ts';

/**
 * Tracks a reference Date that updates whenever the calendar day rolls over in
 * Japan Standard Time (Asia/Tokyo), including after tab sleep or wake.
 */
export function useFieldMessageJstNow(): Date {
  const [referenceNow, setReferenceNow] = useState(() => new Date());

  useEffect(() => {
    let timer: number | undefined;
    const syncAndSchedule = () => {
      window.clearTimeout(timer);
      const nowMs = Date.now();
      const currentDay = jstCalendarDayKey(nowMs);
      setReferenceNow(previous => (jstCalendarDayKey(previous) === currentDay ? previous : new Date(nowMs)));
      const delay = Math.max(50, msUntilNextJstMidnight(nowMs) + 50);
      timer = window.setTimeout(syncAndSchedule, delay);
    };
    const onActive = () => {
      if (document.visibilityState !== 'hidden') syncAndSchedule();
    };
    syncAndSchedule();
    document.addEventListener('visibilitychange', onActive);
    window.addEventListener('focus', onActive);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onActive);
      window.removeEventListener('focus', onActive);
    };
  }, []);

  return referenceNow;
}

type Props = {
  author: string;
  authorBadge?: ReactNode;
  onAuthorClick?: () => void;
  dateTime: string;
  timeLabel?: string;
  metadata?: ReactNode;
  /** Same-minute continuation: keep author and time for screen readers only. */
  hideMeta?: boolean;
  children: ReactNode;
};

export default function FieldMessageBubble({ author, authorBadge, onAuthorClick, dateTime, timeLabel, metadata, hideMeta = false, children }: Props) {
  const resolvedTimeLabel = timeLabel ?? formatFieldMessageTime(dateTime);
  return <div className="field-chat-message-content">
    {hideMeta && !metadata
      ? <span className="field-chat-sr-only">{author}{authorBadge} <time dateTime={dateTime}>{resolvedTimeLabel}</time></span>
      : <div className="field-chat-message-meta">
        {onAuthorClick ? (
          <button type="button" className="field-chat-author-trigger" onClick={onAuthorClick}>
            {author}
          </button>
        ) : (
          <strong>{author}</strong>
        )}
        {authorBadge}<time dateTime={dateTime}>{resolvedTimeLabel}</time>{metadata}
      </div>}
    <div className="field-chat-bubble">{children}</div>
  </div>;
}
