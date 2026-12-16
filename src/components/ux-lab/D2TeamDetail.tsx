import { useMemo, useState } from 'react';
import { ArrowLeft, CalendarDays, ChevronLeft, ChevronRight, FileText, Images, LayoutGrid, Lock, Pencil } from 'lucide-react';
import { TEAM_GALLERY_MAX_ITEMS } from '../../lib/ux-lab-domain.ts';
import type { UxLabEvent, UxLabTeam } from '../../lib/ux-lab-types.ts';
import { SafeMarkdown } from '../SafeMarkdown.tsx';
import { ViewToggle } from './D1Controls.tsx';
import { D1EventCard } from './D1EventCard.tsx';
import { RoleBadge, TeamBanner, TeamIcon, TeamStats } from './D2TeamParts.tsx';
import { D1Context, type D1ContextValue, type D1ViewMode } from './d1-model.ts';
import { pickLocalized } from './d2-media.ts';
import { EventArtwork } from './EventArtwork.tsx';
import { useUxLabI18n } from './i18n.ts';
import { UxSheet } from './UxSheet.tsx';

export interface D2TeamDetailProps {
  team: UxLabTeam;
  events: UxLabEvent[];
  onBack: () => void;
  /** Present only for owner / manager. */
  onEdit?: () => void;
  onOpenInD1: () => void;
}

const noop = () => undefined;

function GalleryLightbox({ team, index, onIndex }: { team: UxLabTeam; index: number | null; onIndex: (next: number | null) => void }) {
  const { t, locale } = useUxLabI18n();
  const count = team.gallery.length;
  const item = index === null ? null : team.gallery[index] ?? null;
  const title = item ? pickLocalized(locale, item.titleZh, item.titleJa) : '';
  const step = (delta: number) => {
    if (index !== null && count > 0) onIndex((index + delta + count) % count);
  };
  return (
    <UxSheet
      open={item !== null}
      title={title}
      onClose={() => onIndex(null)}
      footer={count > 1 ? (
        <div className="ux-d2-lightbox-nav">
          <button type="button" className="ux-btn" onClick={() => step(-1)}>
            <ChevronLeft size={16} aria-hidden="true" />
            <span>{t('d2.teamDetail.prevImage')}</span>
          </button>
          <span className="ux-num">{(index ?? 0) + 1} / {count}</span>
          <button type="button" className="ux-btn" onClick={() => step(1)}>
            <span>{t('d2.teamDetail.nextImage')}</span>
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    >
      {item ? (
        <figure className="ux-d2-lightbox">
          <EventArtwork motif={item.motif} palette={item.palette} code={team.shortCode} aspect="source"
            customUrl={item.customUrl} label={title} />
          <figcaption>{pickLocalized(locale, item.captionZh, item.captionJa)}</figcaption>
        </figure>
      ) : null}
    </UxSheet>
  );
}

/** Team view behind the list: sticky back bar, banner hero, bio, 3×3 wall and the team's event directory. */
export function D2TeamDetail({ team, events, onBack, onEdit, onOpenInD1 }: D2TeamDetailProps) {
  const { t, locale } = useUxLabI18n();
  const [viewMode, setViewMode] = useState<D1ViewMode>('grid');
  const [lightbox, setLightbox] = useState<number | null>(null);
  const teamEvents = useMemo(
    () => events.filter(event => event.teamId === team.id).sort((a, b) => b.startDate.localeCompare(a.startDate)),
    [events, team.id],
  );
  const context = useMemo<D1ContextValue>(() => ({
    perspective: 'team',
    scope: 'team',
    teamId: team.id,
    events: teamEvents,
    folders: [],
    tree: [],
    teamsById: new Map([[team.id, team]]),
    viewMode,
    setViewMode,
    assign: noop,
    unassign: noop,
    requestFolder: () => onOpenInD1(),
  }), [team, teamEvents, viewMode, onOpenInD1]);

  const summary = pickLocalized(locale, team.summaryZh, team.summaryJa);
  const bio = pickLocalized(locale, team.bioMarkdownZh, team.bioMarkdownJa);

  return (
    <section className="ux-d2-detail" aria-label={team.name}>
      <div className="ux-d2-backbar">
        <button type="button" className="ux-btn ux-btn--ghost ux-d2-back" onClick={onBack}>
          <ArrowLeft size={16} aria-hidden="true" />
          <span>{t('d2.backToTeams')}</span>
        </button>
        <span className="ux-d2-backbar-name">
          <TeamIcon team={team} size="sm" />
          <b>{team.name}</b>
        </span>
        {onEdit ? (
          <button type="button" className="ux-btn ux-btn--icon" aria-label={t('d2.editTeam')} title={t('d2.editTeam')} onClick={onEdit}>
            <Pencil size={15} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <header className="ux-d2-hero" data-tone={team.palette}>
        <div className="ux-d2-hero-media">
          <TeamBanner team={team} label={team.name} />
          <TeamIcon team={team} size="xl" className="ux-d2-hero-icon" />
        </div>
        <div className="ux-d2-hero-info">
          <div className="ux-d2-hero-tags">
            <RoleBadge role={team.role} />
            {team.shortCode ? <span className="ux-d2-code">{team.shortCode}</span> : null}
          </div>
          <h2 className="ux-d2-hero-title">{team.name}</h2>
          {summary ? <p className="ux-d2-hero-summary">{summary}</p> : null}
          <TeamStats team={team} />
          <figure className="ux-d2-hero-phone">
            <TeamBanner team={team} aspect="portrait" />
            <figcaption>{t('d2.crop.previewMobile')}</figcaption>
          </figure>
          <div className="ux-d2-hero-actions">
            <button type="button" className="ux-btn ux-btn--primary" onClick={onOpenInD1}>
              <LayoutGrid size={15} aria-hidden="true" />
              <span>{t('d2.openInD1')}</span>
            </button>
            {onEdit ? (
              <button type="button" className="ux-btn" onClick={onEdit}>
                <Pencil size={15} aria-hidden="true" />
                <span>{t('d2.editTeam')}</span>
              </button>
            ) : null}
          </div>
          {onEdit ? null : (
            <p className="ux-d2-readonly" role="note">
              <Lock size={14} aria-hidden="true" />
              <span>{t('d2.teamDetail.readOnlyHint')}</span>
            </p>
          )}
        </div>
      </header>

      <div className="ux-d2-detail-cols">
        <section className="ux-d2-block">
          <h3 className="ux-d2-block-title"><FileText size={16} aria-hidden="true" />{t('d2.teamDetail.bioTitle')}</h3>
          <SafeMarkdown
            content={bio}
            compact
            headingOffset={1}
            emptyFallback={<p className="ux-d2-muted">{t('d2.teamDetail.bioEmpty')}</p>}
          />
        </section>
        <section className="ux-d2-block">
          <h3 className="ux-d2-block-title">
            <Images size={16} aria-hidden="true" />
            {t('d2.teamDetail.galleryTitle')}
            <span className="ux-d2-count ux-num">{team.gallery.length}/{TEAM_GALLERY_MAX_ITEMS}</span>
          </h3>
          {team.gallery.length > 0 ? (
            <ul className="ux-d2-wall">
              {team.gallery.map((item, index) => {
                const title = pickLocalized(locale, item.titleZh, item.titleJa);
                return (
                  <li key={item.id}>
                    <button type="button" className="ux-d2-wall-item" title={title}
                      aria-label={t('d2.teamDetail.viewImage', { title })} onClick={() => setLightbox(index)}>
                      <EventArtwork motif={item.motif} palette={item.palette} code={team.shortCode} aspect="source" customUrl={item.customUrl} />
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : <p className="ux-d2-muted">{t('d2.teamDetail.galleryEmpty')}</p>}
        </section>
      </div>

      <D1Context.Provider value={context}>
        <section className="ux-d2-block ux-d2-events">
          <div className="ux-d2-block-head">
            <h3 className="ux-d2-block-title">
              <CalendarDays size={16} aria-hidden="true" />
              {t('d2.teamDetail.eventsTitle')}
              <span className="ux-result">{t('d1.filter.resultCount', { count: teamEvents.length })}</span>
            </h3>
            <ViewToggle />
          </div>
          {teamEvents.length > 0 ? (
            <div className={viewMode === 'grid' ? 'ux-grid' : 'ux-list'} data-view={viewMode}>
              {teamEvents.map(event => <D1EventCard key={event.id} event={event} viewMode={viewMode} />)}
            </div>
          ) : (
            <div className="ux-empty" role="note">
              <CalendarDays size={22} aria-hidden="true" />
              <span>{t('d2.teamDetail.noEvents')}</span>
            </div>
          )}
        </section>
      </D1Context.Provider>

      <GalleryLightbox team={team} index={lightbox} onIndex={setLightbox} />
    </section>
  );
}

export default D2TeamDetail;
