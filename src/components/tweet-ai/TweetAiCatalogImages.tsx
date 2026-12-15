import { useState } from 'react';
import { X } from 'lucide-react';
import FieldImageViewer from '../FieldImageViewer.tsx';
import type { SourceCatalogImage } from './autofill-model.ts';

export function TweetAiCatalogImages({ images, disabled, onRemove }: {
  images: readonly SourceCatalogImage[];
  disabled?: boolean;
  onRemove: (index: number) => void;
}) {
  const [viewing, setViewing] = useState<number | null>(null);
  if (!images.length) return null;
  return <>
    <ul className="tweet-ai-image-strip">
      {images.map(image => {
        const label = image.label || `品书图 ${image.index + 1}`;
        return <li key={image.index} className="tweet-ai-image-tile">
          <button type="button" className="tweet-ai-image-preview" aria-label={`查看品书原图 ${label}`}
            onClick={() => setViewing(image.index)}>
            <img src={image.previewUrl} alt={label} />
            <span className="tweet-ai-image-badge">{label}</span>
          </button>
          <button type="button" className="tweet-ai-image-remove" aria-label={`剔除品书原图 ${label}`}
            title="剔除此图（不上传至品书图栏位）" disabled={disabled} onClick={() => onRemove(image.index)}>
            <X size={12} aria-hidden="true" />
          </button>
        </li>;
      })}
    </ul>
    {viewing !== null && <FieldImageViewer
      entries={images.map(image => ({ id: String(image.index), url: image.previewUrl, label: image.label || `品书图 ${image.index + 1}` }))}
      initialImageId={String(viewing)} onClose={() => setViewing(null)} />}
  </>;
}
