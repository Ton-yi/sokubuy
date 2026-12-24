import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { Crop, Trash2 } from 'lucide-react';
import { buildCleanWorkspaceUrl, inspectSlugInput, SLUG_MAX_LENGTH } from '../../lib/clean-routes.ts';
import type { TeamEditorDraft, TeamEditorMode } from '../../lib/team-editor-flow.ts';
import {
  TEAM_BANNER_MOTIFS, TEAM_ICON_INITIAL_MAX, TEAM_SHORT_CODE_MAX, TEAM_SUMMARY_MAX,
} from '../../lib/team-profile.ts';
import { useWorkspaceMessages, workspaceTeamMotifLabel } from '../../i18n/workspace.ts';
import ImageUpload from '../ImageUpload.tsx';
import { TeamBrandHeroCard } from './TeamBrandHeroCard.tsx';
import { TeamArtwork } from './TeamBrandVisuals.tsx';
import { CreateBannerSection } from './TeamCreateBannerSection.tsx';
import { useAvatarCropIntake } from './useTeamAvatarCrop.ts';
import './team-editor.css';
import './team-basic-upload.css';

const AvatarCropDialog = lazy(() => import('../AvatarCropDialog.tsx'));
const clip = (value: string, max: number) => [...value].slice(0, max).join('');
const length = (value: string) => [...value].length;

type PasteHandler = (files: File[]) => void;
/** Where the last image was picked, so its error shows on that control and only there. */
type IntakeSpot = 'hero' | 'form';
type IntakeKind = 'icon' | 'banner';

export interface TeamBasicTabProps {
  mode: TeamEditorMode;
  draft: TeamEditorDraft;
  /** Preview URL of the current icon (local object URL or signed remote URL). */
  iconUrl?: string | undefined;
  /** Preview URL of the current banner, so the brand card matches the banner tab. */
  bannerUrl?: string | undefined;
  disabled?: boolean | undefined;
  /** Locks the team name / display name while an earlier create attempt is being verified. */
  identityLocked?: boolean | undefined;
  onPatch: (patch: Partial<TeamEditorDraft>) => void;
  /** Banner master for the brand card and the create-only section (the drawer decodes and opens the dual crop). */
  onPickBanner?: ((file: File) => void) | undefined;
  onRecropBanner?: (() => void) | undefined;
  bannerDecoding?: boolean | undefined;
  bannerError?: string | undefined;
  /** Gives the drawer this tab's image-paste handler (opens the avatar crop); `null` on unmount. */
  registerPasteHandler?: ((handler: PasteHandler | null) => void) | undefined;
}

function Counter({ value, max }: { value: string; max: number }) {
  return <span className="team-field-count ui-num" data-over={length(value) > max ? 'true' : 'false'}>{`${length(value)} / ${max}`}</span>;
}

export default function TeamBasicTab({
  mode, draft, iconUrl, bannerUrl, disabled = false, identityLocked = false, onPatch,
  onPickBanner, onRecropBanner, bannerDecoding = false, bannerError, registerPasteHandler,
}: TeamBasicTabProps) {
  const { t, locale } = useWorkspaceMessages();
  const ids = { name: useId(), display: useId(), slug: useId(), slugHint: useId(), code: useId(), initial: useId(), summary: useId() };
  const previewName = draft.name.trim() || t('teamNewFallbackName');
  const slugInspection = inspectSlugInput(draft.slug);
  const slugInvalid = slugInspection.status !== 'empty' && slugInspection.status !== 'valid';
  const slugPreviewUrl = slugInspection.status === 'valid'
    ? buildCleanWorkspaceUrl({ teamKey: slugInspection.normalized })
    : '';

  // 1:1 icon: click / drop (brand card or uploader) / paste, then crop before it replaces the icon.
  const intake = useAvatarCropIntake(draft.iconFile, file => onPatch({ iconFile: file }));
  const [lastIntake, setLastIntake] = useState<{ spot: IntakeSpot; kind: IntakeKind } | null>(null);
  const hasIcon = Boolean(draft.iconFile || draft.iconPath);
  const iconBlocked = disabled || intake.decoding;

  function intakeError(spot: IntakeSpot, kind: IntakeKind): string {
    if (lastIntake?.spot !== spot || lastIntake.kind !== kind) return '';
    return (kind === 'icon' ? intake.error : bannerError) ?? '';
  }

  function pickIcon(spot: IntakeSpot, file: File) {
    setLastIntake({ spot, kind: 'icon' });
    return intake.pick(file);
  }

  function recropIcon(spot: IntakeSpot) {
    setLastIntake({ spot, kind: 'icon' });
    intake.recrop();
  }

  function pickBanner(spot: IntakeSpot, file: File) {
    setLastIntake({ spot, kind: 'banner' });
    onPickBanner?.(file);
  }

  const iconFieldError = intakeError('form', 'icon');

  const routed = useRef<PasteHandler>(() => {});
  routed.current = files => { if (!iconBlocked && files[0]) void pickIcon('hero', files[0]); };
  useEffect(() => {
    if (!registerPasteHandler) return;
    registerPasteHandler(files => routed.current(files));
    return () => registerPasteHandler(null);
  }, [registerPasteHandler]);

  return <>
    <div className="team-editor-split">
      <TeamBrandHeroCard draft={draft} previewName={previewName} iconUrl={iconUrl} bannerUrl={bannerUrl} disabled={disabled}
        avatar={intake} onPickAvatar={file => { void pickIcon('hero', file); }} onRecropAvatar={() => recropIcon('hero')}
        onPickBanner={onPickBanner ? file => pickBanner('hero', file) : undefined} onRecropBanner={onRecropBanner}
        bannerDecoding={bannerDecoding} error={intakeError('hero', 'icon') || intakeError('hero', 'banner')} onPatch={onPatch} />

      <div className="team-editor-fields">
        <div className="team-field">
          <label htmlFor={ids.name}>{t('teamNameLabel')}</label>
          <input id={ids.name} className="team-input" value={draft.name} maxLength={120} required autoComplete="off"
            disabled={disabled || identityLocked} placeholder={t('teamNamePlaceholder')} onChange={event => onPatch({ name: event.currentTarget.value })} />
        </div>
        {mode === 'create' ? (
          <div className="team-field">
            <label htmlFor={ids.display}>{t('teamDisplayNameLabel')}</label>
            <input id={ids.display} className="team-input" value={draft.displayName} maxLength={80} required autoComplete="nickname"
              disabled={disabled || identityLocked} placeholder={t('teamDisplayNamePlaceholder')} onChange={event => onPatch({ displayName: event.currentTarget.value })} />
          </div>
        ) : null}
        <div className="team-field">
          <label htmlFor={ids.slug}>{t('teamSlugLabel')}<Counter value={draft.slug} max={SLUG_MAX_LENGTH} /></label>
          <input id={ids.slug} className="team-input" style={{ fontFamily: 'var(--ui-font-mono)' }}
            value={draft.slug} maxLength={SLUG_MAX_LENGTH} autoComplete="off" autoCapitalize="none" spellCheck={false}
            disabled={disabled} placeholder={t('teamSlugPlaceholder')} aria-invalid={slugInvalid || undefined} aria-describedby={ids.slugHint}
            onChange={event => onPatch({ slug: event.currentTarget.value.toLowerCase() })} />
          <p id={ids.slugHint} className="team-field-hint"
            style={slugInvalid ? { color: 'var(--ui-danger-fg)' } : slugPreviewUrl ? { color: 'var(--ui-ok-fg)' } : undefined}>
            {slugInspection.status === 'valid'
              ? t('teamSlugPreview', { url: slugPreviewUrl })
              : slugInspection.status === 'reserved'
                ? t('teamSlugReservedErr', { slug: slugInspection.normalized })
                : slugInvalid
                  ? t('teamSlugFormatErr')
                  : t('teamSlugHint')}
          </p>
        </div>
        <div className="team-field-row">
          <div className="team-field">
            <label htmlFor={ids.code}>{t('teamShortCodeLabel')} <Counter value={draft.shortCode} max={TEAM_SHORT_CODE_MAX} /></label>
            <input id={ids.code} className="team-input team-code-input" value={draft.shortCode} disabled={disabled} placeholder="MATSU"
              onChange={event => onPatch({ shortCode: clip(event.currentTarget.value.toUpperCase(), TEAM_SHORT_CODE_MAX) })} />
          </div>
          <div className="team-field">
            <label htmlFor={ids.initial}>{t('teamIconInitialLabel')} <Counter value={draft.iconInitial} max={TEAM_ICON_INITIAL_MAX} /></label>
            <input id={ids.initial} className="team-input" value={draft.iconInitial} disabled={disabled} placeholder={t('teamIconInitialPlaceholder')}
              onChange={event => onPatch({ iconInitial: clip(event.currentTarget.value, TEAM_ICON_INITIAL_MAX) })} />
          </div>
        </div>
        <div className="team-field">
          <label htmlFor={ids.summary}>{t('teamSummaryLabel')} <Counter value={draft.summary} max={TEAM_SUMMARY_MAX} /></label>
          <textarea id={ids.summary} className="team-input" rows={2} value={draft.summary} disabled={disabled}
            placeholder={t('teamSummaryPlaceholder')}
            onChange={event => onPatch({ summary: clip(event.currentTarget.value.replace(/\r?\n/g, ' '), TEAM_SUMMARY_MAX) })} />
        </div>

        <fieldset className="team-field team-fieldset">
          <legend>{t('teamMotifLegend')}</legend>
          <div className="team-motifs">
            {TEAM_BANNER_MOTIFS.map(motif => (
              <button key={motif} type="button" className="team-motif-option" aria-pressed={draft.bannerMotif === motif}
                disabled={disabled} onClick={() => onPatch({ bannerMotif: motif })}>
                <TeamArtwork palette={draft.palette} motif={motif} code={draft.shortCode} />
                <span>{workspaceTeamMotifLabel(motif, locale)}</span>
              </button>
            ))}
          </div>
          <p className="team-field-hint">{t('teamMotifHint')}</p>
        </fieldset>

        <div className="team-field">
          <span className="team-field-label">{t('teamIconFieldLabel')}</span>
          <div className="team-basic-avatar-intake">
            <ImageUpload compact disabled={iconBlocked} onFile={file => pickIcon('form', file)}
              dropLabel={intake.decoding ? t('teamIconDropReading') : hasIcon ? t('teamIconDropReplace') : t('teamIconDropUpload')} />
            {hasIcon ? (
              <div className="team-inline">
                {intake.canRecrop ? (
                  <button type="button" className="team-text-btn" disabled={iconBlocked} onClick={() => recropIcon('form')}>
                    <Crop size={13} aria-hidden="true" />{t('teamRecropBtn')}
                  </button>
                ) : null}
                <button type="button" className="team-text-btn" data-tone="danger" disabled={iconBlocked}
                  onClick={() => { intake.forget(); onPatch({ iconFile: null, iconPath: null }); }}>
                  <Trash2 size={13} aria-hidden="true" />{t('teamRemoveAvatarBtn')}
                </button>
              </div>
            ) : null}
          </div>
          {iconFieldError ? <p className="team-notice" data-tone="error" role="alert">{iconFieldError}</p> : null}
          <p className="team-field-hint">{t('teamIconHint')}</p>
        </div>

        {mode === 'create' && onPickBanner ? (
          <CreateBannerSection draft={draft} bannerUrl={bannerUrl} decoding={bannerDecoding}
            error={intakeError('form', 'banner')} disabled={disabled}
            onPickBanner={file => pickBanner('form', file)} onRecropBanner={onRecropBanner} onPatch={onPatch} />
        ) : null}
      </div>
    </div>
    {intake.pending ? (
      <Suspense fallback={null}>
        <AvatarCropDialog open source={intake.pending.source} initialState={intake.pending.initial}
          onOpenChange={next => { if (!next) intake.close(); }} onConfirm={intake.confirm} />
      </Suspense>
    ) : null}
  </>;
}
