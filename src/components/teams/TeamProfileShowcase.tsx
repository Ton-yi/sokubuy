import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { BookOpen, ChevronDown, ChevronUp, ImageIcon, ImagePlus, Images, Map as MapIcon, Pencil, RefreshCw } from 'lucide-react';
import { resolveTeamUiPermissions, type TeamEditorTabId } from '../../lib/team-editor-flow.ts';
import { loadTeamProfile, TEAM_GALLERY_MAX_ITEMS, type TeamProfile } from '../../lib/team-profile.ts';
import { useTeamAssets } from '../../lib/useTeamAssets.ts';
import type { TeamRow } from '../../lib/workspace-selection.ts';
import { getLocale } from '../../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages } from '../../i18n/workspace.ts';
import { Button } from '../../ui/index.ts';
import { SafeMarkdown } from '../SafeMarkdown.tsx';
import { TeamArtwork, TeamAvatar, TeamCodeTag, TeamRoleBadge, TeamStatsRow } from './TeamBrandVisuals.tsx';

const FieldImageViewer = lazy(() => import('../FieldImageViewer.tsx'));
const COLLAPSE_KEY = 'sokubuy.team-showcase.collapsed.v1';

export interface TeamProfileShowcaseProps {
  team: TeamRow;
  /** Preloaded (or SSR) profile. When omitted, formal members load it with `client` / `userId`. */
  profile?: TeamProfile | null | undefined;
  /** Pre-signed asset URLs keyed by storage path (SSR / tests). Merged with live signatures. */
  assetUrls?: ReadonlyMap<string, string> | undefined;
  client?: SupabaseClient | null | undefined;
  userId?: string | null | undefined;
  reloadToken?: number | undefined;
  disabled?: boolean | undefined;
  onEdit?: ((tab?: TeamEditorTabId) => void) | undefined;
  onOpenMaps?: (() => void) | undefined;
  onProfileLoaded?: ((profile: TeamProfile) => void) | undefined;
}

/** Team home header. Event-only guests get an isolated header that never reads team assets. */
export default function TeamProfileShowcase(props: TeamProfileShowcaseProps) {
  if (props.team.membershipKind === 'event_guest') return <GuestTeamHeader team={props.team} />;
  return <FormalTeamShowcase {...props} />;
}

function GuestTeamHeader({ team }: { team: TeamRow }) {
  const { t } = useWorkspaceMessages();
  return (
    <header className="team-guest" data-team-guest-isolated="true">
      <TeamAvatar name={team.name} palette="pine" size="md" />
      <div className="team-guest-text">
        <h1>{team.name}</h1>
        <p>{t('teamShowcaseGuestIsolated')}</p>
      </div>
    </header>
  );
}

type ShortcutTab = Extract<TeamEditorTabId, 'banner' | 'basic' | 'gallery' | 'bio'>;
const SHORTCUT_ICONS = { banner: ImagePlus, basic: Pencil, gallery: Images, bio: Pencil } as const;

/** Owner / admin quick entry into one editor tab. No hooks: rendered inline next to the content it edits. */
function EditShortcut({ tab, label, text, placement, disabled, onEdit }: {
  tab: ShortcutTab; label: string; text?: string | undefined; placement: 'banner' | 'avatar' | 'panel' | 'cta';
  disabled: boolean; onEdit: (tab: TeamEditorTabId) => void;
}) {
  const Icon = placement === 'cta' ? ImagePlus : SHORTCUT_ICONS[tab];
  return (
    <button type="button" className="team-edit-shortcut" data-edit-shortcut={tab} data-placement={placement}
      aria-label={text ? undefined : label} title={label} disabled={disabled}
      onClick={event => { event.stopPropagation(); onEdit(tab); }}>
      <Icon size={placement === 'avatar' ? 13 : 14} aria-hidden="true" />
      {text ? <span>{text}</span> : null}
    </button>
  );
}

function readCollapsed(): boolean {
  try { return typeof window !== 'undefined' && window.localStorage.getItem(COLLAPSE_KEY) === '1'; } catch { return false; }
}
function writeCollapsed(value: boolean) {
  try { window.localStorage.setItem(COLLAPSE_KEY, value ? '1' : '0'); } catch { /* Remembering is optional. */ }
}

function FormalTeamShowcase({
  team, profile: providedProfile, assetUrls, client, userId, reloadToken = 0, disabled = false, onEdit, onOpenMaps, onProfileLoaded,
}: TeamProfileShowcaseProps) {
  const { t } = useWorkspaceMessages();
  const [loaded, setLoaded] = useState<{ scope: string; profile: TeamProfile }>();
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const loadedCallback = useRef(onProfileLoaded);
  loadedCallback.current = onProfileLoaded;
  const scope = `${userId ?? ''}:${team.id}`;
  const shouldLoad = !providedProfile && Boolean(client && userId);

  useEffect(() => {
    if (!shouldLoad || !client || !userId) return;
    const controller = new AbortController();
    setLoading(true); setLoadError('');
    loadTeamProfile(client, userId, team.id, controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setLoaded({ scope, profile: next });
      loadedCallback.current?.(next);
    }).catch(cause => {
      if (!controller.signal.aborted) setLoadError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('teamEditorLoadErr'));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [shouldLoad, client, userId, team.id, scope, reloadToken, retry]);

  const profile = providedProfile ?? (loaded?.scope === scope ? loaded.profile : undefined);
  const paths = useMemo(() => profile
    ? [profile.iconPath, profile.bannerPath, ...profile.gallery.map(item => item.path)]
    : [team.iconPath, team.bannerPath], [profile, team.iconPath, team.bannerPath]);
  const signed = useTeamAssets(client, userId, paths);
  const urlOf = (path: string | null | undefined) => path ? assetUrls?.get(path) ?? signed.get(path) : undefined;

  const role = profile?.teamRole ?? team.role;
  const permissions = resolveTeamUiPermissions({ role, membershipKind: team.membershipKind });
  const canEdit = permissions.canEditProfile && profile?.canEdit !== false && Boolean(onEdit);
  const edit = canEdit && onEdit ? onEdit : null;
  const name = profile?.teamName ?? team.name;
  const palette = profile?.palette ?? team.palette ?? 'pine';
  const motif = profile?.bannerMotif ?? team.bannerMotif ?? 'comiket';
  const shortCode = profile?.shortCode ?? team.shortCode ?? '';
  const summary = profile?.summary ?? team.summary ?? '';
  const iconInitial = profile?.iconInitial ?? team.iconInitial;
  const iconPath = profile ? profile.iconPath : team.iconPath;
  const bannerPath = profile ? profile.bannerPath : team.bannerPath;
  const bannerCrop = profile ? profile.bannerCrop : team.bannerCrop;
  const gallery = profile?.gallery ?? [];
  const stats = {
    memberCount: profile?.memberCount ?? team.memberCount,
    totalEventCount: profile?.totalEventCount ?? team.totalEventCount,
    activeEventCount: profile?.activeEventCount ?? team.activeEventCount,
  };

  function toggleCollapsed() {
    setCollapsed(current => { writeCollapsed(!current); return !current; });
  }

  const editButton = canEdit ? (
    <Button variant="secondary" size="sm" scene="crisp" disabled={disabled} data-team-profile-edit=""
      onClick={() => onEdit?.('basic')}>
      <Pencil size={13} aria-hidden="true" />{t('teamsEditTeamBtn')}
    </Button>
  ) : null;
  const mapsButton = onOpenMaps ? (
    <Button variant="secondary" size="sm" scene="crisp" disabled={disabled} onClick={onOpenMaps}>
      <MapIcon size={14} aria-hidden="true" />{t('teamShowcaseManageMaps')}
    </Button>
  ) : null;
  const toggleButton = (
    <Button variant="ghost" size="sm" scene="crisp" className="team-hero-toggle" aria-expanded={!collapsed}
      onClick={toggleCollapsed}>
      {collapsed ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronUp size={14} aria-hidden="true" />}
      {collapsed ? t('teamShowcaseExpandHome') : t('commonCollapse')}
    </Button>
  );

  const viewerEntries = gallery.map((item, index) => ({
    id: item.path, label: item.caption || t('teamGalleryItemLabel', { index: index + 1 }),
    alt: item.caption || t('teamShowcaseGalleryAlt', { name, index: index + 1 }),
    url: urlOf(item.path), loading: !urlOf(item.path),
  }));

  return (
    <section className="team-showcase" aria-label={t('teamShowcaseAria', { name })}>
      <header className="team-hero" data-palette={palette} data-collapsed={collapsed ? 'true' : 'false'}>
        {collapsed ? (
          <div className="team-hero-bar">
            <TeamAvatar name={name} palette={palette} iconInitial={iconInitial} imageUrl={urlOf(iconPath)} size="sm" />
            <h1 className="team-hero-title">{name}</h1>
            <TeamRoleBadge role={role} />
            <TeamCodeTag code={shortCode} />
            {mapsButton}
            {editButton}
            {toggleButton}
          </div>
        ) : <>
          <div className="team-hero-media">
            <TeamArtwork palette={palette} motif={motif} code={shortCode} crop={bannerCrop}
              imageUrl={bannerPath ? urlOf(bannerPath) : undefined} label={t('teamShowcaseBannerLabel', { name })} />
            {edit ? <EditShortcut tab="banner" placement="banner" text={t('teamShowcaseEditBanner')} label={t('teamShowcaseEditBanner')} disabled={disabled} onEdit={edit} /> : null}
            {toggleButton}
          </div>
          <div className="team-hero-body">
            <TeamAvatar name={name} palette={palette} iconInitial={iconInitial} imageUrl={urlOf(iconPath)} size="xl"
              className="team-hero-icon" />
            {edit ? <EditShortcut tab="basic" placement="avatar" label={t('teamShowcaseEditAvatarBasic')} disabled={disabled} onEdit={edit} /> : null}
            <div className="team-hero-head">
              <h1 className="team-hero-title">{name}</h1>
              <TeamRoleBadge role={role} />
              <TeamCodeTag code={shortCode} />
            </div>
            {summary ? <p className="team-hero-summary">{summary}</p> : null}
            <TeamStatsRow {...stats} />
            <div className="team-hero-actions">
              {mapsButton}
              <span className="team-hero-actions-end">{editButton}</span>
            </div>
          </div>
        </>}
      </header>

      {loadError ? (
        <p className="team-notice" data-tone="error" role="alert">
          <span>{loadError}</span>
          <Button variant="ghost" size="sm" scene="crisp" disabled={loading} onClick={() => setRetry(v => v + 1)}>
            <RefreshCw size={13} aria-hidden="true" />{t('commonRetry')}
          </Button>
        </p>
      ) : null}

      {!collapsed ? (
        <div className="team-detail">
          <section className="team-panel" aria-label={t('teamShowcaseBioHeading')}>
            <div className="team-panel-head">
              <h2 className="team-panel-title"><BookOpen size={15} aria-hidden="true" />{t('teamShowcaseBioHeading')}</h2>
              {edit ? <EditShortcut tab="bio" placement="panel" text={t('teamShowcaseEditBio')} label={t('teamShowcaseEditBio')} disabled={disabled} onEdit={edit} /> : null}
            </div>
            {profile ? (
              <SafeMarkdown content={profile.bioMarkdown} headingOffset={2}
                emptyFallback={<p className="team-placeholder">{canEdit ? t('teamShowcaseBioEmptyEditable') : t('teamShowcaseBioEmptyReadonly')}</p>} />
            ) : <p className="team-placeholder">{loading ? t('teamShowcaseBioLoading') : t('teamShowcaseBioNotLoaded')}</p>}
          </section>
          <section className="team-panel" aria-label={t('teamShowcaseGalleryHeading')}>
            <div className="team-panel-head">
              <h2 className="team-panel-title">
                <Images size={15} aria-hidden="true" />{t('teamShowcaseGalleryHeading')}
                <span className="ui-num">{`${gallery.length} / ${TEAM_GALLERY_MAX_ITEMS}`}</span>
              </h2>
              {edit && gallery.length ? (
                <EditShortcut tab="gallery" placement="panel" text={t('teamShowcaseManageGallery')} label={t('teamShowcaseManageGallery')} disabled={disabled} onEdit={edit} />
              ) : null}
            </div>
            {gallery.length ? (
              <ul className="team-gallery-wall" data-team-gallery-wall="">
                {gallery.map((item, index) => {
                  const url = urlOf(item.path);
                  return (
                    <li key={item.path}>
                      <button type="button" className="team-wall-item" title={item.caption || undefined}
                        aria-label={item.caption
                          ? t('teamShowcaseViewGalleryCaptionAria', { index: index + 1, caption: item.caption })
                          : t('teamShowcaseViewGalleryAria', { index: index + 1 })}
                        onClick={event => { restoreRef.current = event.currentTarget; setViewerId(item.path); }}>
                        {url ? <img src={url} alt="" loading="lazy" draggable={false} />
                          : <span className="team-wall-pending"><ImageIcon size={18} aria-hidden="true" /></span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="team-placeholder team-gallery-empty" data-team-gallery-wall="">
                <span>{profile ? (canEdit ? t('teamShowcaseGalleryEmptyEditable') : t('teamShowcaseGalleryEmptyReadonly')) : loading ? t('teamShowcaseGalleryLoading') : t('teamShowcaseGalleryNotLoaded')}</span>
                {edit && profile ? (
                  <EditShortcut tab="gallery" placement="cta" text={t('teamShowcaseAddGallery')} label={t('teamShowcaseAddGallery')} disabled={disabled} onEdit={edit} />
                ) : null}
              </p>
            )}
          </section>
        </div>
      ) : null}

      {viewerId && viewerEntries.length ? (
        <Suspense fallback={null}>
          <FieldImageViewer entries={viewerEntries} initialImageId={viewerId} restoreTo={restoreRef.current}
            onClose={() => setViewerId(null)} />
        </Suspense>
      ) : null}
    </section>
  );
}
