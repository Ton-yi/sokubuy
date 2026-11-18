import type { ReactNode } from 'react';

type Props = {
  author: string;
  dateTime: string;
  timeLabel: string;
  metadata?: ReactNode;
  children: ReactNode;
};

export default function FieldMessageBubble({ author, dateTime, timeLabel, metadata, children }: Props) {
  return <div className="field-chat-message-content">
    <div className="field-chat-message-meta">
      <strong>{author}</strong><time dateTime={dateTime}>{timeLabel}</time>{metadata}
    </div>
    <div className="field-chat-bubble">{children}</div>
  </div>;
}
