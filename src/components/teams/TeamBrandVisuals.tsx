import type { CSSProperties, ReactNode } from 'react';
import { CalendarClock, CalendarDays, Crown, Images, ShieldCheck, UserRound, Users } from 'lucide-react';
import {
  createDefaultDualBannerCrop, cropToCssImageTransform, type DualAspectBannerCrop, type NormCropRect,
} from '../../lib/dual-aspect-crop.ts';
import { TEAM_GALLERY_MAX_ITEMS, type TeamBannerMotif, type TeamPalette } from '../../lib/team-profile.ts';
import type { TeamRole } from '../../lib/workspace-selection.ts';
import { useWorkspaceMessages, workspaceTeamRoleLabel } from '../../i18n/workspace.ts';
import './teams-production.css';

export const TEAM_PALETTE_LABELS: Record<TeamPalette, string> = {
  pine: '松叶绿', sky: '晴空蓝', terracotta: '陶土橙', indigo: '靛青紫',
};
export const TEAM_MOTIF_LABELS: Record<TeamBannerMotif, string> = {
  comiket: '综合展棚', comitia: '创作志', vocalo: '电子声波', music: '音乐唱片', shrine: '鸟居祭典', grid: '摊位网格',
};

export function cx(...names: Array<string | false | null | undefined>): string {
  return names.filter(Boolean).join(' ');
}

/** One or two leading characters for the 1:1 badge when no icon image is uploaded. */
export function teamInitialOf(name: string, iconInitial?: string | null, fallback = '团'): string {
  const custom = [...(iconInitial ?? '').trim()].slice(0, 2).join('');
  if (custom) return custom;
  const first = [...name.trim()][0];
  return first ? first.toUpperCase() : fallback;
}

// The vector master is authored at 4:3 (400 × 300), like the uploaded master images.
const VIEW_W = 400;
const VIEW_H = 300;
const DEFAULT_CROP = createDefaultDualBannerCrop({ width: 1600, height: 1200 });
const range = (count: number) => Array.from({ length: count }, (_, index) => index);

function rectStyle(rect: NormCropRect): CSSProperties {
  const css = cropToCssImageTransform(rect);
  return { width: css.widthPct, height: css.heightPct, left: css.leftPct, top: css.topPct };
}

function MotifMark({ motif }: { motif: TeamBannerMotif }): ReactNode {
  switch (motif) {
    case 'comiket':
      return <>
        <circle className="team-art-spark" cx="352" cy="64" r="20" />
        {[278, 312, 346].map(c => <path key={c} className="team-art-od" d={`M${c - 14} 92H${c + 14}L${c + 6} 114H${c - 6}Z`} />)}
        <rect className="team-art-od" x="258" y="150" width="120" height="8" rx="1" />
      </>;
    case 'comitia':
      return <>
        {[-8, 5].map((deg, i) => <rect key={deg} className={i ? 'team-art-od' : 'team-art-odl'} x="286" y="66" width="70" height="92" rx="3"
          transform={`rotate(${deg} 321 112)`} />)}
        <circle className="team-art-spark" cx="372" cy="70" r="10" />
      </>;
    case 'vocalo':
      return <>
        {[18, 34].map(r => <circle key={r} className="team-art-odl" cx="318" cy="112" r={r} />)}
        <circle className="team-art-spark" cx="318" cy="112" r="8" />
        <path className="team-art-odl" d="M258 172L270 156L282 186L294 150L306 180L318 162L330 176" />
      </>;
    case 'music':
      return <>
        {[54, 38, 22].map(r => <circle key={r} className="team-art-odl" cx="326" cy="110" r={r} />)}
        <circle className="team-art-spark" cx="326" cy="110" r="10" />
      </>;
    case 'shrine':
      return <>
        <circle className="team-art-spark" cx="320" cy="64" r="24" />
        <path className="team-art-od" d="M260 86Q320 74 384 86L380 96Q320 88 264 96Z" />
        <rect className="team-art-od" x="276" y="108" width="90" height="7" />
        <rect className="team-art-od" x="286" y="94" width="9" height="72" />
        <rect className="team-art-od" x="348" y="94" width="9" height="72" />
      </>;
    default:
      return <>
        {range(9).map(i => <rect key={i} className="team-art-od" x={266 + (i % 3) * 38} y={70 + Math.floor(i / 3) * 30}
          width="28" height="16" rx="2" opacity={i % 4 === 0 ? 1 : 0.55} />)}
        <circle className="team-art-spark" cx="370" cy="170" r="8" />
      </>;
  }
}

export interface TeamArtworkProps {
  palette: TeamPalette;
  motif: TeamBannerMotif;
  code?: string | null | undefined;
  crop?: DualAspectBannerCrop | null | undefined;
  aspect?: 'landscape' | 'portrait' | 'square';
  imageUrl?: string | null | undefined;
  label?: string | undefined;
  className?: string | undefined;
}

/** 16:9 / 9:16 team banner: uploaded master projected through the dual crop, else the preset vector art. */
export function TeamArtwork({ palette, motif, code, crop, aspect = 'landscape', imageUrl, label, className }: TeamArtworkProps) {
  const source = crop ?? (imageUrl ? null : DEFAULT_CROP);
  const rect = source ? (aspect === 'portrait' ? source.portrait : source.landscape) : null;
  const style: CSSProperties = rect && aspect !== 'square' ? rectStyle(rect) : { inset: 0, width: '100%', height: '100%' };
  const mark = (code ?? '').trim().slice(0, 6).toUpperCase() || 'TEAM';
  return (
    <div className={cx('team-art', className)} data-palette={palette} data-aspect={aspect} data-motif={motif}
      role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {imageUrl ? <img className="team-art-canvas team-art-photo" src={imageUrl} alt="" draggable={false} style={style} /> : (
        <svg className="team-art-canvas" style={style} viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} preserveAspectRatio="xMidYMid slice"
          aria-hidden="true" focusable="false">
          <rect className="team-art-paper" width={VIEW_W} height={VIEW_H} />
          <polygon className="team-art-deep" points="236,0 400,0 400,300 150,300" />
          <polygon className="team-art-accent" points="214,0 224,0 138,300 128,300" />
          <text className="team-art-type team-art-mark" x="20" y="244" fontSize={Math.min(116, Math.round(520 / mark.length))}>{mark}</text>
          <MotifMark motif={motif} />
          <circle className="team-art-badge" cx="200" cy="116" r="34" />
          <rect className="team-art-ink" x="164" y="160" width="72" height="22" rx="11" />
          <text className="team-art-type team-art-pill" x="200" y="175.5" fontSize="12.5" textAnchor="middle">{mark}</text>
          <rect className="team-art-band" x="0" y="262" width={VIEW_W} height="38" />
        </svg>
      )}
    </div>
  );
}

export type TeamAvatarSize = 'sm' | 'md' | 'lg' | 'xl';

/** 1:1 team icon: uploaded image (cover) or a palette tile with one or two initials. */
export function TeamAvatar({ name, palette, iconInitial, imageUrl, size = 'md', className }: {
  name: string; palette: TeamPalette; iconInitial?: string | null | undefined; imageUrl?: string | null | undefined;
  size?: TeamAvatarSize; className?: string | undefined;
}) {
  const { t } = useWorkspaceMessages();
  const initial = teamInitialOf(name, iconInitial, t('teamDefaultInitial'));
  return (
    <span className={cx('team-avatar', className)} data-palette={palette} data-size={size}
      data-chars={[...initial].length > 1 ? '2' : '1'} aria-hidden="true">
      {imageUrl ? <img src={imageUrl} alt="" draggable={false} /> : <b>{initial}</b>}
    </span>
  );
}

const ROLE_ICONS = { owner: Crown, admin: ShieldCheck, member: UserRound, guest: UserRound } as const;

export function TeamRoleBadge({ role, className }: { role: TeamRole; className?: string }) {
  const { locale } = useWorkspaceMessages();
  const Icon = ROLE_ICONS[role] ?? UserRound;
  return (
    <span className={cx('team-role', className)} data-role={role}>
      <Icon size={12} strokeWidth={2.4} aria-hidden="true" />
      <span>{workspaceTeamRoleLabel(role, locale)}</span>
    </span>
  );
}

export function TeamCodeTag({ code }: { code?: string | null | undefined }) {
  const value = (code ?? '').trim();
  return value ? <span className="team-code">{value}</span> : null;
}

export function TeamStatsRow({ memberCount, totalEventCount, activeEventCount, className }: {
  memberCount?: number | undefined; totalEventCount?: number | undefined; activeEventCount?: number | undefined; className?: string;
}) {
  const { t } = useWorkspaceMessages();
  return (
    <ul className={cx('team-stats', className)} aria-label={t('teamStatsAria')}>
      <li data-kind="active"><CalendarClock size={14} aria-hidden="true" /><span>{t('teamStatActive', { count: activeEventCount ?? 0 })}</span></li>
      <li><CalendarDays size={14} aria-hidden="true" /><span>{t('teamStatEvents', { count: totalEventCount ?? 0 })}</span></li>
      <li><Users size={14} aria-hidden="true" /><span>{t('teamStatMembers', { count: memberCount ?? 0 })}</span></li>
    </ul>
  );
}

export function TeamGalleryCountTag({ count }: { count: number }) {
  const { t } = useWorkspaceMessages();
  return (
    <span className="team-gallery-tag ui-num" data-full={count >= TEAM_GALLERY_MAX_ITEMS ? 'true' : 'false'}>
      <Images size={13} aria-hidden="true" />
      <span>{t('teamStatGallery', { count, max: TEAM_GALLERY_MAX_ITEMS })}</span>
    </span>
  );
}
