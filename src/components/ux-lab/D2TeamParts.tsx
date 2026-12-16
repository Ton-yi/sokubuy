import { CalendarClock, CalendarDays, Crown, Images, LayoutGrid, Pencil, ShieldCheck, Ticket, UserRound, Users } from 'lucide-react';
import { TEAM_GALLERY_MAX_ITEMS } from '../../lib/ux-lab-domain.ts';
import type { UxLabTeam, UxLabTeamRole } from '../../lib/ux-lab-types.ts';
import { EventArtwork } from './EventArtwork.tsx';
import { iconInitialOf, pickLocalized } from './d2-media.ts';
import { roleMessageKey, useUxLabI18n } from './i18n.ts';

const ROLE_ICONS = {
  owner: Crown,
  manager: ShieldCheck,
  member: UserRound,
  guest: Ticket,
} as const;

function cx(...names: Array<string | false | null | undefined>): string {
  return names.filter(Boolean).join(' ');
}

/** Semantic OKLCH role capsule: owner / manager / member / guest. */
export function RoleBadge({ role, className }: { role: UxLabTeamRole; className?: string }) {
  const { t } = useUxLabI18n();
  const Icon = ROLE_ICONS[role] ?? UserRound;
  return (
    <span className={cx('ux-d2-role', className)} data-role={role}>
      <Icon size={12} strokeWidth={2.4} aria-hidden="true" />
      <span>{t(roleMessageKey(role))}</span>
    </span>
  );
}

export type TeamIconSize = 'sm' | 'md' | 'lg' | 'xl';

/** 1:1 team icon: uploaded image (object-fit cover) or tone tile with one or two initials. */
export function TeamIcon({
  team,
  size = 'md',
  className,
}: {
  team: Pick<UxLabTeam, 'palette' | 'iconInitial' | 'iconCustomUrl' | 'name'>;
  size?: TeamIconSize;
  className?: string;
}) {
  const initial = iconInitialOf(team);
  return (
    <span
      className={cx('ux-d2-icon', className)}
      data-tone={team.palette}
      data-size={size}
      data-chars={[...initial].length > 1 ? '2' : '1'}
      aria-hidden="true"
    >
      {team.iconCustomUrl
        ? <img src={team.iconCustomUrl} alt="" draggable={false} />
        : <b>{initial}</b>}
    </span>
  );
}

/** Team banner driven by the same dual-aspect crop + optional uploaded master image. */
export function TeamBanner({
  team,
  aspect = 'landscape',
  label,
}: {
  team: Pick<UxLabTeam, 'motif' | 'palette' | 'shortCode' | 'bannerCrop' | 'bannerCustomUrl'>;
  aspect?: 'landscape' | 'portrait';
  label?: string;
}) {
  return (
    <EventArtwork
      motif={team.motif}
      palette={team.palette}
      code={team.shortCode}
      crop={team.bannerCrop}
      aspect={aspect}
      customUrl={team.bannerCustomUrl}
      label={label}
    />
  );
}

export function TeamStats({ team, className }: { team: UxLabTeam; className?: string }) {
  const { t } = useUxLabI18n();
  return (
    <ul className={cx('ux-d2-stats', className)}>
      <li data-kind="active">
        <CalendarClock size={14} aria-hidden="true" />
        <span>{t('d2.activeEventsCount', { count: team.activeEventCount })}</span>
      </li>
      <li>
        <CalendarDays size={14} aria-hidden="true" />
        <span>{t('d2.totalEventsCount', { count: team.totalEventCount })}</span>
      </li>
      <li>
        <Users size={14} aria-hidden="true" />
        <span>{t('d2.membersCount', { count: team.memberCount })}</span>
      </li>
    </ul>
  );
}

export function GalleryCountTag({ count }: { count: number }) {
  const { t } = useUxLabI18n();
  return (
    <span className="ux-d2-gallery-tag ux-num" data-full={count >= TEAM_GALLERY_MAX_ITEMS ? 'true' : 'false'}>
      <Images size={13} aria-hidden="true" />
      <span>{t('d2.galleryCount', { count, max: TEAM_GALLERY_MAX_ITEMS })}</span>
    </span>
  );
}

export interface D2TeamCardProps {
  team: UxLabTeam;
  /** Ring + scroll target (just created, or the card the user came back from). */
  highlighted?: boolean;
  /** Shows the "new" capsule for a team created in this session. */
  isNew?: boolean;
  onOpen: () => void;
  onOpenInD1: () => void;
  /** Only provided for owner / manager teams. */
  onEdit?: () => void;
}

/** List-page card: 16:9 banner, overlapping 1:1 icon, role capsule, stats, summary and quick actions. */
export function D2TeamCard({ team, highlighted = false, isNew = false, onOpen, onOpenInD1, onEdit }: D2TeamCardProps) {
  const { t, locale } = useUxLabI18n();
  const summary = pickLocalized(locale, team.summaryZh, team.summaryJa);
  return (
    <article
      className="ux-d2-card"
      data-team-id={team.id}
      data-tone={team.palette}
      data-highlight={highlighted ? 'true' : 'false'}
    >
      <button
        type="button"
        className="ux-d2-card-hit"
        aria-label={t('d2.card.open', { name: team.name })}
        onClick={onOpen}
      />
      <div className="ux-d2-card-media">
        <TeamBanner team={team} />
        <RoleBadge role={team.role} className="ux-d2-card-role" />
        {isNew ? <span className="ux-d2-new">{t('d2.card.newBadge')}</span> : null}
      </div>
      <div className="ux-d2-card-body">
        <TeamIcon team={team} size="lg" className="ux-d2-card-icon" />
        <div className="ux-d2-card-head">
          <h3 className="ux-d2-card-title">{team.name}</h3>
          {team.shortCode ? <span className="ux-d2-code">{team.shortCode}</span> : null}
        </div>
        {summary ? <p className="ux-d2-card-summary">{summary}</p> : null}
        <TeamStats team={team} />
        <div className="ux-d2-card-foot">
          <GalleryCountTag count={team.gallery.length} />
          <span className="ux-d2-card-actions">
            <button
              type="button"
              className="ux-btn ux-btn--tonal ux-btn--icon"
              aria-label={t('d2.openInD1')}
              title={t('d2.openInD1')}
              onClick={onOpenInD1}
            >
              <LayoutGrid size={16} aria-hidden="true" />
            </button>
            {onEdit ? (
              <button
                type="button"
                className="ux-btn ux-btn--icon"
                aria-label={t('d2.editTeam')}
                title={t('d2.editTeam')}
                onClick={onEdit}
              >
                <Pencil size={15} aria-hidden="true" />
              </button>
            ) : null}
          </span>
        </div>
      </div>
    </article>
  );
}
