import { useState, type ChangeEvent, type DragEvent } from 'react';
import { ChevronLeft, ChevronRight, GripVertical, ImagePlus, Plus, Trash2 } from 'lucide-react';
import {
  addTeamGalleryItem,
  removeTeamGalleryItem,
  reorderTeamGalleryItem,
  TEAM_GALLERY_MAX_ITEMS,
  validateTeamGallery,
} from '../../lib/ux-lab-domain.ts';
import { SAMPLE_GALLERY_TEMPLATES } from '../../lib/ux-lab-fixtures.ts';
import type { UxLabTeamGalleryItem } from '../../lib/ux-lab-types.ts';
import { EventArtwork } from './EventArtwork.tsx';
import { createLocalId, pickLocalized } from './d2-media.ts';
import { getUxLabTranslator, useUxLabI18n } from './i18n.ts';

export interface D2GalleryGridProps {
  items: UxLabTeamGalleryItem[];
  onChange: (next: UxLabTeamGalleryItem[]) => void;
  /** Blob URL factory owned by the editor session. */
  createUrl: (file: Blob) => string | undefined;
  /** Releases a URL removed from the draft (no-op for URLs the session did not create). */
  releaseUrl: (url?: string) => void;
  /** Short code printed on sample artwork. */
  code: string;
}

const tZh = getUxLabTranslator('zh-CN');
const tJa = getUxLabTranslator('ja');

function templateAt(index: number) {
  return SAMPLE_GALLERY_TEMPLATES[index % SAMPLE_GALLERY_TEMPLATES.length];
}

/**
 * 3 × 3 gallery manager. Every mutation goes through the pure domain helpers, so the 9-item cap,
 * reorder bounds and removal stay identical to the tested rules.
 */
export function D2GalleryGrid({ items, onChange, createUrl, releaseUrl, code }: D2GalleryGridProps) {
  const { t, locale } = useUxLabI18n();
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [blocked, setBlocked] = useState(false);
  const status = validateTeamGallery(items);
  const full = status.remaining <= 0;

  const addSample = () => {
    const result = addTeamGalleryItem(items, { id: createLocalId('gal'), ...templateAt(items.length) });
    setBlocked(!result.ok);
    if (result.ok) onChange(result.items);
  };

  const addFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = '';
    let next = items;
    let overflow = false;
    for (const file of files) {
      if (next.length >= TEAM_GALLERY_MAX_ITEMS) {
        overflow = true;
        break;
      }
      const url = createUrl(file);
      if (!url) break;
      const base = templateAt(next.length);
      const name = file.name.replace(/\.[^.]+$/, '').slice(0, 40) || base.captionZh;
      const result = addTeamGalleryItem(next, {
        ...base,
        id: createLocalId('gal'),
        titleZh: tZh('d2.editor.galleryUploadedTitle'),
        titleJa: tJa('d2.editor.galleryUploadedTitle'),
        captionZh: name,
        captionJa: name,
        customUrl: url,
      });
      if (!result.ok) {
        releaseUrl(url);
        overflow = true;
        break;
      }
      next = result.items;
    }
    setBlocked(overflow);
    if (next !== items) onChange(next);
  };

  const remove = (item: UxLabTeamGalleryItem) => {
    releaseUrl(item.customUrl);
    setBlocked(false);
    onChange(removeTeamGalleryItem(items, item.id));
  };

  const move = (from: number, to: number) => onChange(reorderTeamGalleryItem(items, from, to));

  const resetDrag = () => {
    setDragIndex(null);
    setOverIndex(null);
  };

  const onDrop = (event: DragEvent<HTMLLIElement>, to: number) => {
    event.preventDefault();
    const from = dragIndex ?? Number.parseInt(event.dataTransfer.getData('text/plain'), 10);
    if (Number.isInteger(from)) move(from, to);
    resetDrag();
  };

  const emptySlots = Math.max(0, TEAM_GALLERY_MAX_ITEMS - items.length);

  return (
    <div className="ux-gal">
      <div className="ux-gal-head">
        <div className="ux-gal-meter">
          <strong className="ux-num">{status.count} / {TEAM_GALLERY_MAX_ITEMS}</strong>
          <span className="ux-gal-pips" role="img" aria-label={`${status.count} / ${TEAM_GALLERY_MAX_ITEMS}`}>
            {Array.from({ length: TEAM_GALLERY_MAX_ITEMS }, (_, index) => (
              <i key={index} data-on={index < status.count ? 'true' : 'false'} />
            ))}
          </span>
        </div>
        <p className="ux-gal-note" data-full={full ? 'true' : 'false'} role="status">
          {full ? t('d2.editor.galleryLimitReached') : t('d2.editor.galleryProgress', { count: status.count, remaining: status.remaining })}
        </p>
        <div className="ux-gal-actions">
          <button type="button" className="ux-btn ux-btn--tonal" disabled={full} onClick={addSample}>
            <Plus size={15} aria-hidden="true" />
            <span>{t('d2.editor.galleryAddSample')}</span>
          </button>
          <label className="ux-btn ux-d2-upload" data-disabled={full ? 'true' : 'false'}>
            <ImagePlus size={15} aria-hidden="true" />
            <span>{t('d2.editor.galleryUpload')}</span>
            <input type="file" accept="image/*" multiple disabled={full} className="ux-visually-hidden" onChange={addFiles} />
          </label>
        </div>
        {blocked && !full ? <p className="ux-error" role="alert">{t('d2.editor.galleryLimitReached')}</p> : null}
        {items.length > 1 ? <p className="ux-d2-hint ux-gal-drag-hint">{t('d2.editor.galleryDragHint')}</p> : null}
      </div>

      {items.length === 0 ? <p className="ux-d2-hint">{t('d2.editor.galleryEmpty')}</p> : null}

      <ol className="ux-gal-grid">
        {items.map((item, index) => {
          const title = pickLocalized(locale, item.titleZh, item.titleJa);
          return (
            <li
              key={item.id}
              className="ux-gal-cell"
              draggable
              data-drag={dragIndex === index ? 'source' : overIndex === index && dragIndex !== null ? 'over' : 'none'}
              onDragStart={event => {
                setDragIndex(index);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', String(index));
              }}
              onDragOver={event => {
                if (dragIndex === null) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                if (overIndex !== index) setOverIndex(index);
              }}
              onDrop={event => onDrop(event, index)}
              onDragEnd={resetDrag}
            >
              <div className="ux-gal-art">
                <EventArtwork motif={item.motif} palette={item.palette} code={code} aspect="source" customUrl={item.customUrl} />
                <span className="ux-gal-index ux-num">{index + 1}</span>
                <GripVertical className="ux-gal-grip" size={14} aria-hidden="true" />
                <button
                  type="button"
                  className="ux-btn ux-btn--icon ux-gal-remove"
                  aria-label={`${t('d2.editor.galleryRemove')} · ${title}`}
                  title={t('d2.editor.galleryRemove')}
                  onClick={() => remove(item)}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </div>
              <span className="ux-gal-title" title={title}>{title}</span>
              <div className="ux-gal-moves">
                <button
                  type="button"
                  className="ux-btn"
                  disabled={index === 0}
                  aria-label={`${t('d2.editor.galleryMovePrev')} · ${title}`}
                  title={t('d2.editor.galleryMovePrev')}
                  onClick={() => move(index, index - 1)}
                >
                  <ChevronLeft size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="ux-btn"
                  disabled={index === items.length - 1}
                  aria-label={`${t('d2.editor.galleryMoveNext')} · ${title}`}
                  title={t('d2.editor.galleryMoveNext')}
                  onClick={() => move(index, index + 1)}
                >
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              </div>
            </li>
          );
        })}
        {Array.from({ length: emptySlots }, (_, index) => (
          <li key={`slot-${index}`} className="ux-gal-cell ux-gal-slot" aria-hidden="true">
            <span className="ux-num">{items.length + index + 1}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export default D2GalleryGrid;
