import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Check, Crop, ImagePlus, Link2 } from 'lucide-react';
import type { SupportedLocale } from '../../i18n/index.ts';
import { mapsFormatImageIntakeNotice, useMapsMessages } from '../../i18n/maps.ts';
import { useWorkspaceMessages, workspaceTeamPaletteLabel } from '../../i18n/workspace.ts';
import { DEFAULT_SITE_URL } from '../../lib/access-passphrase-ux.ts';
import { buildCleanWorkspaceUrl, inspectSlugInput } from '../../lib/clean-routes.ts';
import { classifyDrag, planImageIntake } from '../../lib/image-drop-routing.ts';
import type { TeamEditorDraft } from '../../lib/team-editor-flow.ts';
import { TEAM_PALETTES } from '../../lib/team-profile.ts';
import { useCopyFeedback } from '../access-passphrase-controls.tsx';
import { SlugLivePreviewBar } from '../activity-studio/EventStudioPreviewWidgets.tsx';
import { TEAM_BANNER_ACCEPT } from './TeamBannerTab.tsx';
import { TeamArtwork, TeamAvatar, TeamCodeTag } from './TeamBrandVisuals.tsx';
import type { AvatarCropIntake } from './useTeamAvatarCrop.ts';
import './team-editor.css';
import './team-basic-upload.css';

type Copy = readonly [zh: string, ja: string, en: string];
const COPY = {
  link: ['团队短网址', 'チームの短縮URL', 'Team short URL'],
  linkIdle: ['填写短路径后，这里会变成可复制的短网址。', '短縮パスを入力すると、コピーできる短縮URLになります。', 'Enter a short path to get a short URL you can copy.'],
  linkInvalid: ['这个短路径还不能使用。', 'この短縮パスはまだ使えません。', 'This short path can’t be used yet.'],
} as const satisfies Record<string, Copy>;
const say = (locale: SupportedLocale, copy: Copy) => locale === 'ja' ? copy[1] : locale === 'en' ? copy[2] : copy[0];

const ONE_IMAGE = { remaining: 1, multiple: false } as const;

/** Single-image drop target; other drags pass through untouched. */
function useImageDrop(blocked: boolean, onFile: (file: File) => void, onNotice: (notice: string) => void) {
  const { t, locale } = useMapsMessages();
  const [dragging, setDragging] = useState(false);
  return {
    dragging: dragging && !blocked,
    zone: {
      onDragOver(event: DragEvent<HTMLElement>) {
        if (classifyDrag(event.dataTransfer.types, null) !== 'external-files') return;
        event.preventDefault();
        event.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
        if (!blocked) setDragging(true);
      },
      onDragLeave() { setDragging(false); },
      onDrop(event: DragEvent<HTMLElement>) {
        if (classifyDrag(event.dataTransfer.types, null) !== 'external-files') return;
        event.preventDefault();
        setDragging(false);
        if (blocked) return;
        const files = Array.from(event.dataTransfer.files);
        const plan = planImageIntake(files, ONE_IMAGE);
        const image = plan.accepted[0];
        onNotice(image ? '' : mapsFormatImageIntakeNotice(t, locale, files, plan, ONE_IMAGE));
        if (image) onFile(image);
      },
    },
  };
}

/** A near miss between the two drop targets must not make the browser open the file and lose the draft. */
function blockStrayDrop(event: DragEvent<HTMLElement>) {
  if (event.isDefaultPrevented() || classifyDrag(event.dataTransfer.types, null) !== 'external-files') return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'none';
}

/** Short URL capsule: muted until the slug is usable, then the live bar with one-click copy. */
function HeroShortLink({ slug }: { slug: string }) {
  const { locale } = useWorkspaceMessages();
  const { copiedKey, copyError, copy } = useCopyFeedback();
  const { normalized, status } = inspectSlugInput(slug);
  if (status === 'valid') {
    const url = buildCleanWorkspaceUrl({ teamKey: normalized });
    return <>
      <SlugLivePreviewBar fullUrl={url} slug={normalized} label={say(locale, COPY.link)} copied={copiedKey === url}
        onCopy={() => { void copy(url, url); }} />
      {copyError ? <p className="team-notice" data-tone="error" role="alert">{copyError}</p> : null}
    </>;
  }
  const empty = status === 'empty';
  return (
    <div className="team-brand-hero-link" data-state={empty ? 'idle' : 'invalid'}>
      <p className="team-brand-hero-link-url">
        <Link2 size={14} aria-hidden="true" />
        <span>{DEFAULT_SITE_URL}<b>{empty ? '<slug>' : normalized}</b></span>
      </p>
      <p className="team-field-hint">{say(locale, empty ? COPY.linkIdle : COPY.linkInvalid)}</p>
    </div>
  );
}

export interface TeamBrandHeroCardProps {
  draft: TeamEditorDraft;
  previewName: string;
  iconUrl?: string | undefined;
  bannerUrl?: string | undefined;
  disabled?: boolean | undefined;
  avatar: Pick<AvatarCropIntake, 'canRecrop' | 'decoding'>;
  onPickAvatar: (file: File) => void;
  onRecropAvatar: () => void;
  /** Without a pick or recrop handler the banner is a plain preview. */
  onPickBanner?: ((file: File) => void) | undefined;
  onRecropBanner?: (() => void) | undefined;
  bannerDecoding?: boolean | undefined;
  /** Decode error of an image picked on this card. */
  error?: string | undefined;
  onPatch: (patch: Partial<TeamEditorDraft>) => void;
}

/** Live brand card: banner, 1:1 avatar, name, short URL and palette. Banner and avatar are sibling buttons. */
export function TeamBrandHeroCard({
  draft, previewName, iconUrl, bannerUrl, disabled = false, avatar, onPickAvatar, onRecropAvatar,
  onPickBanner, onRecropBanner, bannerDecoding = false, error, onPatch,
}: TeamBrandHeroCardProps) {
  const { t, locale } = useWorkspaceMessages();
  const avatarInput = useRef<HTMLInputElement | null>(null);
  const bannerInput = useRef<HTMLInputElement | null>(null);
  const [notice, setNotice] = useState('');

  const hasIcon = Boolean(draft.iconFile || draft.iconPath);
  const avatarBlocked = disabled || avatar.decoding;
  const avatarDrop = useImageDrop(avatarBlocked, onPickAvatar, setNotice);
  const avatarLabel = avatar.canRecrop ? t('teamIconRecrop') : hasIcon ? t('teamIconReplace') : t('teamIconUpload');

  const hasBanner = Boolean(draft.bannerFile || draft.bannerPath);
  const canRecropBanner = hasBanner && Boolean(bannerUrl && onRecropBanner);
  const bannerBlocked = disabled || bannerDecoding;
  const bannerDrop = useImageDrop(bannerBlocked || !onPickBanner, file => onPickBanner?.(file), setNotice);
  const bannerAction = canRecropBanner ? t('teamBannerActionRecrop') : hasBanner ? t('teamBannerActionReplace') : t('teamBannerActionPick');
  const bannerCue = bannerDecoding ? t('teamIconDropReading') : bannerDrop.dragging ? t('teamBannerDropRelease')
    : canRecropBanner ? t('teamBannerClickRecrop') : t('teamBannerClickPick');

  function activate(blocked: boolean, recrop: (() => void) | false | undefined, input: HTMLInputElement | null) {
    if (blocked) return;
    setNotice('');
    if (recrop) recrop(); else input?.click();
  }

  function choose(event: ChangeEvent<HTMLInputElement>, onFile: ((file: File) => void) | undefined) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setNotice('');
    onFile?.(file);
  }

  const art = <TeamArtwork palette={draft.palette} motif={draft.bannerMotif} code={draft.shortCode} crop={draft.bannerCrop} imageUrl={bannerUrl} />;
  const message = notice || error;
  return (
    <section className="team-hero team-brand-hero" data-palette={draft.palette} aria-label={t('teamCardPreviewAria')}
      onDragOver={blockStrayDrop} onDrop={blockStrayDrop}>
      {onPickBanner || canRecropBanner ? (
        <button type="button" className="team-brand-hero-banner" data-dragging={bannerDrop.dragging || undefined}
          aria-disabled={bannerBlocked || undefined} aria-busy={bannerDecoding || undefined}
          aria-label={onPickBanner ? t('teamBannerPreviewAria', { action: bannerAction, caption: t('dualCropLandscape') }) : bannerAction}
          onClick={() => activate(bannerBlocked, canRecropBanner && onRecropBanner, bannerInput.current)} {...bannerDrop.zone}>
          {art}
          <span className="team-brand-hero-cue" aria-hidden="true">
            {canRecropBanner ? <Crop size={12} /> : <ImagePlus size={12} />}{bannerCue}
          </span>
        </button>
      ) : <div className="team-brand-hero-banner">{art}</div>}
      {onPickBanner ? (
        <input ref={bannerInput} type="file" hidden accept={TEAM_BANNER_ACCEPT} disabled={bannerBlocked}
          onChange={event => choose(event, onPickBanner)} />
      ) : null}

      <div className="team-brand-hero-body">
        <button type="button" className="team-basic-avatar-hit team-brand-hero-avatar" data-dragging={avatarDrop.dragging || undefined}
          aria-disabled={avatarBlocked || undefined} aria-busy={avatar.decoding || undefined}
          aria-label={avatarLabel} title={t('teamIconTitleWithDrop', { label: avatarLabel })}
          onClick={() => activate(avatarBlocked, avatar.canRecrop && onRecropAvatar, avatarInput.current)} {...avatarDrop.zone}>
          <TeamAvatar name={previewName} palette={draft.palette} iconInitial={draft.iconInitial} imageUrl={iconUrl} size="xl" />
          <span className="team-basic-avatar-badge" aria-hidden="true">
            {avatar.canRecrop ? <Crop size={14} /> : <ImagePlus size={14} />}
          </span>
        </button>
        <input ref={avatarInput} type="file" hidden accept="image/*" disabled={avatarBlocked}
          onChange={event => choose(event, onPickAvatar)} />

        <div className="team-brand-hero-id">
          <div className="team-hero-head">
            <h3 className="team-hero-title">{previewName}</h3>
            <TeamCodeTag code={draft.shortCode} />
          </div>
          <p className="team-card-summary">{draft.summary.trim() || t('teamSummaryFallback')}</p>
        </div>
        <HeroShortLink slug={draft.slug} />
        {message ? <p className="team-notice" data-tone="error" role="alert">{message}</p> : null}

        <fieldset className="team-field team-fieldset">
          <legend>{t('teamPaletteLegend')}</legend>
          <div className="team-swatches">
            {TEAM_PALETTES.map(palette => (
              <button key={palette} type="button" className="team-palette-swatch" data-palette={palette}
                aria-pressed={draft.palette === palette} disabled={disabled} onClick={() => onPatch({ palette })}>
                <span className="team-swatch-dot" aria-hidden="true">{draft.palette === palette ? <Check size={14} /> : null}</span>
                <span>{workspaceTeamPaletteLabel(palette, locale)}</span>
              </button>
            ))}
          </div>
        </fieldset>
      </div>
    </section>
  );
}
