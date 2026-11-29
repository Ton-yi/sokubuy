import { useId, useMemo, useState } from 'react';
import { ChevronDown, Image as ImageIcon, Paperclip, StickyNote } from 'lucide-react';
import type { CloudDemandTask } from '../lib/cloud-demand.ts';
import { useFieldImageSource, type FieldImageGalleryEntry } from '../lib/field-image-gallery.ts';
import { buildFieldRouteNoteSummary } from '../lib/field-route-note-summary.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import FieldCachedImage from './FieldCachedImage.tsx';
import FieldImageViewer from './FieldImageViewer.tsx';
import './field-route-note-bar.css';

export type FieldRouteNoteBarProps = {
  scope: FieldTaskLocationScope;
  rows: readonly CloudDemandTask[];
  boothKey: string;
};

type Opening = { boothKey: string; id: string; trigger: HTMLButtonElement };

const EMPTY_GALLERY: readonly FieldImageGalleryEntry[] = [];

/**
 * Compact single-line booth & customer note bar for route/map preview sheets
 * (low / middle stops) with smooth in-place expand/collapse and lightbox image preview.
 *
 * Recommended mount position: directly inside `.field-sheet-content` right above
 * `<FieldDetailSections>` (also CSS-compatible as the first child of `.field-detail-sections`).
 * Renders `null` (0px height) when the booth has no notes and no note images.
 */
export default function FieldRouteNoteBar({ scope, rows, boothKey }: FieldRouteNoteBarProps) {
  const summary = useMemo(() => buildFieldRouteNoteSummary(rows), [rows]);
  const panelId = useId();
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [opening, setOpening] = useState<Opening>();

  const expanded = expandedKey === boothKey;
  const activeOpening = opening?.boothKey === boothKey ? opening : undefined;

  const { allImages, imagesByEntry } = useMemo(() => {
    const flat: FieldImageGalleryEntry[] = [];
    const byEntry = new Map<string, FieldImageGalleryEntry[]>();
    if (!summary) return { allImages: flat, imagesByEntry: byEntry };

    for (const entry of summary.entries) {
      const list: FieldImageGalleryEntry[] = [];
      entry.images.forEach((image, index) => {
        const sourceId = image.path ? `path:${image.path}` : image.url ? `url:${image.url}` : '';
        if (!sourceId) return;
        const item: FieldImageGalleryEntry = {
          id: `${entry.id}:${index}:${sourceId}`,
          kind: 'product',
          label: `${entry.label} 备注图 ${index + 1}`,
          image,
        };
        list.push(item);
        flat.push(item);
      });
      if (list.length > 0) byEntry.set(entry.id, list);
    }
    return { allImages: flat, imagesByEntry: byEntry };
  }, [summary]);

  // Sign note images only when expanded so rapid route hopping stays lightweight.
  const signed = useFieldImageSource(scope, expanded ? allImages : EMPTY_GALLERY);
  const signedById = useMemo(() => new Map(signed.images.map(item => [item.id, item])), [signed.images]);

  if (!summary) return null;

  return (
    <section
      className="field-route-note-bar"
      aria-label="摊位与订单备注摘要"
      data-expanded={expanded || undefined}
      data-no-swipe=""
      onClick={event => event.stopPropagation()}
    >
      <button
        type="button"
        className="field-route-note-bar__toggle"
        aria-expanded={expanded}
        aria-controls={panelId}
        data-no-swipe=""
        onClick={event => {
          event.stopPropagation();
          setExpandedKey(current => (current === boothKey ? null : boothKey));
        }}
      >
        <StickyNote className="field-route-note-bar__icon" size={13} aria-hidden="true" />
        <span className="field-route-note-bar__preview" title={summary.previewText}>
          {summary.entries.map((entry, index) => {
            const inline = entry.text.replace(/\s+/gu, ' ').trim();
            return (
              <span key={entry.id} className="field-route-note-bar__segment" data-shared={entry.id === 'shared' || undefined}>
                {index > 0 && <span className="field-route-note-bar__sep" aria-hidden="true"> · </span>}
                <span className="field-route-note-bar__tag" data-shared={entry.id === 'shared' || undefined}>
                  [{entry.shortLabel}]
                </span>
                {' '}
                <span className="field-route-note-bar__body-text">
                  {inline || `附图 ${entry.images.length} 张`}
                </span>
              </span>
            );
          })}
        </span>
        {summary.totalImages > 0 && (
          <span className="field-route-note-bar__attach" aria-label={`${summary.totalImages} 张备注附图`}>
            <Paperclip size={11} aria-hidden="true" />
            <span>{summary.totalImages}</span>
          </span>
        )}
        <ChevronDown className="field-route-note-bar__chevron" size={14} aria-hidden="true" />
      </button>

      <div id={panelId} className="field-route-note-bar__panel" inert={!expanded || undefined}>
        <div className="field-route-note-bar__panel-inner">
          <div className="field-route-note-bar__body" data-no-swipe="">
            {summary.entries.map(entry => {
              const entryGallery = imagesByEntry.get(entry.id) ?? EMPTY_GALLERY;
              const isShared = entry.id === 'shared';
              return (
                <div key={entry.id} className="field-route-note-bar__item">
                  <div className="field-route-note-bar__item-head">
                    <span className="field-route-note-bar__badge" data-shared={isShared || undefined}>
                      {entry.label}
                    </span>
                    {entryGallery.length > 0 && (
                      <span className="field-route-note-bar__item-count" aria-label={`附图 ${entryGallery.length} 张`}>
                        <ImageIcon size={11} aria-hidden="true" />
                        <span>{entryGallery.length}</span>
                      </span>
                    )}
                  </div>
                  {entry.text && (
                    <p className="field-route-note-bar__text">{entry.text}</p>
                  )}
                  {entryGallery.length > 0 && (
                    <div className="field-route-note-bar__thumbs" data-field-sheet-pull="" data-no-swipe="" role="group" aria-label={`${entry.label}备注附图`}>
                      {entryGallery.map(item => {
                        const resolved = signedById.get(item.id);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className="field-route-note-bar__thumb"
                            data-no-swipe=""
                            aria-label={`查看${item.label}`}
                            onClick={event => {
                              event.stopPropagation();
                              setOpening({ boothKey, id: item.id, trigger: event.currentTarget });
                            }}
                          >
                            {resolved?.url ? (
                              <FieldCachedImage
                                resource={resolved.resource}
                                src={resolved.url}
                                alt=""
                                draggable={false}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                              />
                            ) : (
                              <ImageIcon size={14} aria-hidden="true" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {activeOpening && (
        <FieldImageViewer
          entries={signed.images}
          initialImageId={activeOpening.id}
          restoreTo={activeOpening.trigger}
          onRetry={signed.retry}
          onClose={() => setOpening(undefined)}
        />
      )}
    </section>
  );
}
