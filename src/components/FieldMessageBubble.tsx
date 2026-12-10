import type { ReactNode } from 'react';

type Props = {
  author: string;
  authorBadge?: ReactNode;
  onAuthorClick?: () => void;
  dateTime: string;
  timeLabel: string;
  metadata?: ReactNode;
  /** Same-minute continuation: keep author and time for screen readers only. */
  hideMeta?: boolean;
  children: ReactNode;
};

export default function FieldMessageBubble({ author, authorBadge, onAuthorClick, dateTime, timeLabel, metadata, hideMeta = false, children }: Props) {
  return <div className="field-chat-message-content">
    {hideMeta && !metadata
      ? <span className="field-chat-sr-only">{author}{authorBadge} <time dateTime={dateTime}>{timeLabel}</time></span>
      : <div className="field-chat-message-meta">
        {onAuthorClick ? (
          <button type="button" className="field-chat-author-trigger" onClick={onAuthorClick}>
            {author}
          </button>
        ) : (
          <strong>{author}</strong>
        )}
        {authorBadge}<time dateTime={dateTime}>{timeLabel}</time>{metadata}
      </div>}
    <div className="field-chat-bubble">{children}</div>
  </div>;
}
