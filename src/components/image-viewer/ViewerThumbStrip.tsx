import { useEffect, useRef } from 'react';
import type { FieldImageResource } from '../../lib/field-image-bytes.ts';
import FieldCachedImage from '../FieldCachedImage.tsx';

type ThumbEntry = { id: string; label: string; url?: string; resource?: FieldImageResource };
type Props = {
  entries: readonly ThumbEntry[];
  selectedIndex: number;
  onSelect: (index: number) => void;
};

/** Desktop thumbnail strip. One tab stop (the current image); arrow keys switch images through the viewer. */
export default function ViewerThumbStrip({ entries, selectedIndex, onSelect }: Props) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = listRef.current;
    const current = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!list || !current) return;
    current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // Keyboard users switching with ←/→ keep focus on the new current thumbnail.
    if (list.contains(document.activeElement) && document.activeElement !== current) current.focus({ preventScroll: true });
  }, [selectedIndex]);

  if (entries.length < 2) return null;
  return <nav className="field-image-viewer__island field-image-viewer__thumbs" aria-label="图片缩略图" data-chrome-optional="">
    <div ref={listRef} className="field-image-viewer__thumb-list">
      {entries.map((entry, index) => {
        const current = index === selectedIndex;
        return <button key={entry.id} type="button" className="field-image-viewer__thumb"
          aria-label={`第 ${index + 1} 张：${entry.label}`} title={entry.label}
          aria-current={current ? 'true' : undefined} tabIndex={current ? 0 : -1} onClick={() => onSelect(index)}>
          {entry.url
            ? <FieldCachedImage src={entry.url} resource={entry.resource} alt="" loading="lazy" decoding="async"
              draggable={false} referrerPolicy="no-referrer" />
            : <span className="field-image-viewer__thumb-index" aria-hidden="true">{index + 1}</span>}
        </button>;
      })}
    </div>
  </nav>;
}
