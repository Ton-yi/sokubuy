import type { ReactNode } from 'react';

type Props = {
  author: string;
  authorBadge?: ReactNode;
  dateTime: string;
  timeLabel: string;
  metadata?: ReactNode;
  children: ReactNode;
};

export default function FieldMessageBubble({ author, authorBadge, dateTime, timeLabel, metadata, children }: Props) {
  return <div className="field-chat-message-content">
    <div className="field-chat-message-meta">
      <strong>{author}</strong>{authorBadge}<time dateTime={dateTime}>{timeLabel}</time>{metadata}
    </div>
    <div className="field-chat-bubble">{children}</div>
  </div>;
}
