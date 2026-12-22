import { useState } from 'react';
import { X } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import FieldImageViewer from '../FieldImageViewer.tsx';
import type { SourceCatalogImage } from './autofill-model.ts';

export function TweetAiCatalogImages({ images, disabled, onRemove }: {
  images: readonly SourceCatalogImage[];
  disabled?: boolean;
  onRemove: (index: number) => void;
}) {
  const { t } = useTasksMessages();
  const [viewing, setViewing] = useState<number | null>(null);
  if (!images.length) return null;
  return <>
    <ul className="tweet-ai-image-strip">
      {images.map(image => {
        const label = image.label || t('aiCatalogImageIndexed', { index: image.index + 1 });
        return <li key={image.index} className="tweet-ai-image-tile">
          <button type="button" className="tweet-ai-image-preview" aria-label={t('aiViewCatalogOriginalAria', { label })}
            onClick={() => setViewing(image.index)}>
            <img src={image.previewUrl} alt={label} />
            <span className="tweet-ai-image-badge">{label}</span>
          </button>
          <button type="button" className="tweet-ai-image-remove" aria-label={t('aiExcludeCatalogOriginalAria', { label })}
            title={t('aiExcludeCatalogOriginalTitle')} disabled={disabled} onClick={() => onRemove(image.index)}>
            <X size={12} aria-hidden="true" />
          </button>
        </li>;
      })}
    </ul>
    {viewing !== null && <FieldImageViewer
      entries={images.map(image => ({ id: String(image.index), url: image.previewUrl, label: image.label || t('aiCatalogImageIndexed', { index: image.index + 1 }) }))}
      initialImageId={String(viewing)} onClose={() => setViewing(null)} />}
  </>;
}
