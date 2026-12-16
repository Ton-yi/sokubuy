import { FolderInput } from 'lucide-react';
import type { UxLabEvent, UxLabFolder } from '../../lib/ux-lab-types.ts';
import { EventArtwork } from './EventArtwork.tsx';
import { useD1 } from './d1-model.ts';
import { formatLocalizedDateRange, useUxLabI18n } from './i18n.ts';

export interface D1OrganizePanelProps {
  /** Folder the unfiled events would be filed into; `null` disables the file buttons. */
  currentFolder: UxLabFolder | null;
  unfiled: UxLabEvent[];
}

/** Phone folder drawer: lists unfiled events with a one-tap "file here" into the selected folder. */
export function D1OrganizePanel({ currentFolder, unfiled }: D1OrganizePanelProps) {
  const { assign } = useD1();
  const { t, locale } = useUxLabI18n();
  return (
    <section className="ux-c-organize" aria-label={t('d1.folder.organizeTitle')}>
      <h3 className="ux-label">{t('d1.folder.organizeTitle')}</h3>
      <p className="ux-c-organize-hint">
        {currentFolder ? t('d1.folder.organizeHint', { folder: currentFolder.name }) : t('d1.folder.organizePick')}
      </p>
      {unfiled.length === 0 ? (
        <p className="ux-c-organize-empty">{t('d1.folder.organizeEmpty')}</p>
      ) : (
        <ul className="ux-c-org-list">
          {unfiled.map(event => (
            <li key={event.id} className="ux-c-org-row">
              <span className="ux-c-org-thumb">
                <EventArtwork motif={event.motif} palette={event.palette} code={event.bannerCode} crop={event.bannerCrop} aspect="portrait" />
              </span>
              <span className="ux-c-org-text">
                <strong>{event.name}</strong>
                <span className="ux-num">{formatLocalizedDateRange(event.startDate, event.endDate, event.days, locale)}</span>
              </span>
              <button type="button" className="ux-btn ux-btn--tonal" disabled={!currentFolder}
                onClick={() => { if (currentFolder) assign(currentFolder.id, [event.id]); }}>
                <FolderInput size={15} aria-hidden="true" />
                <span>{t('d1.folder.fileHere')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default D1OrganizePanel;
