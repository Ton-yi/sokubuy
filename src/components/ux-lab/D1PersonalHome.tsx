import { useId } from 'react';
import { ArrowRight, FolderTree } from 'lucide-react';
import { PERSONAL_HOME_RECENT_LIMIT, selectPersonalHomeRecentEvents } from '../../lib/ux-lab-domain.ts';
import { EmptyState, EventCollection, ViewToggle } from './D1Controls.tsx';
import { useD1 } from './d1-model.ts';
import { useUxLabI18n } from './i18n.ts';

export interface D1PersonalHomeProps {
  /** Switch to the personal "all joined events" manager (cross-team private folders). */
  onViewAll: () => void;
}

/**
 * Personal Home: strictly the latest 10 joined events (by `joinedOrder`), never a full archive.
 * Older events stay one tap away in the personal manager page.
 */
export function D1PersonalHome({ onViewAll }: D1PersonalHomeProps) {
  const { events } = useD1();
  const { t } = useUxLabI18n();
  const headingId = useId();
  const slice = selectPersonalHomeRecentEvents(events, PERSONAL_HOME_RECENT_LIMIT);
  const viewAllLabel = t('d1.personalHome.viewAll', { total: slice.totalCount });

  return (
    <section className="ux-home" aria-labelledby={headingId}>
      <header className="ux-home-head">
        <div className="ux-home-titles">
          <h2 id={headingId} className="ux-section-title">
            {t('d1.personalHome.heading')}
            <span className="ux-home-badge ux-num">
              {slice.visible.length} / {slice.totalCount}
            </span>
          </h2>
          <p className="ux-section-sub">{t('d1.personalHome.caption', { limit: PERSONAL_HOME_RECENT_LIMIT })}</p>
        </div>
        <div className="ux-home-actions">
          <ViewToggle compact />
          <button type="button" className="ux-btn ux-btn--tonal ux-home-all" onClick={onViewAll}>
            <FolderTree size={15} aria-hidden="true" />
            <span>{viewAllLabel}</span>
          </button>
        </div>
      </header>

      {slice.visible.length > 0 ? (
        <ol className="ux-home-rank" aria-label={t('d1.personalHome.heading')}>
          {slice.visible.map((event, index) => (
            <li key={event.id} className="ux-home-rank-item" title={event.name}>
              <span className="ux-num">{String(index + 1).padStart(2, '0')}</span>
              <span className="ux-home-rank-name">{event.bannerCode}</span>
            </li>
          ))}
        </ol>
      ) : null}

      {slice.visible.length > 0 ? <EventCollection events={slice.visible} /> : <EmptyState />}

      <footer className="ux-home-foot">
        {slice.hasMore ? (
          <p className="ux-home-hint ux-num">{t('d1.personalHome.moreHint', { hidden: slice.hiddenCount })}</p>
        ) : null}
        <button type="button" className="ux-btn ux-btn--primary ux-home-all" onClick={onViewAll}>
          <FolderTree size={16} aria-hidden="true" />
          <span>{viewAllLabel}</span>
          <ArrowRight size={16} aria-hidden="true" />
        </button>
      </footer>
    </section>
  );
}

export default D1PersonalHome;
