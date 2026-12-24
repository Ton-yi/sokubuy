import { lazy, Suspense, useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { Check, Crop, ImagePlus, Trash2 } from 'lucide-react';
import { buildCleanWorkspaceUrl, inspectSlugInput, SLUG_MAX_LENGTH } from '../../lib/clean-routes.ts';
import { classifyDrag, planImageIntake } from '../../lib/image-drop-routing.ts';
import type { TeamEditorDraft, TeamEditorMode } from '../../lib/team-editor-flow.ts';
import {
  TEAM_BANNER_MOTIFS, TEAM_ICON_INITIAL_MAX, TEAM_PALETTES, TEAM_SHORT_CODE_MAX, TEAM_SUMMARY_MAX,
} from '../../lib/team-profile.ts';
import { useWorkspaceMessages, workspaceTeamMotifLabel, workspaceTeamPaletteLabel } from '../../i18n/workspace.ts';
import ImageUpload from '../ImageUpload.tsx';
import { useCopyFeedback } from '../access-passphrase-controls.tsx';
import { SlugLivePreviewBar } from '../activity-studio/EventStudioPreviewWidgets.tsx';
import { TeamArtwork, TeamAvatar, TeamCodeTag } from './TeamBrandVisuals.tsx';
import { CreateBannerSection } from './TeamCreateBannerSection.tsx';
import { useAvatarCropIntake } from './useTeamAvatarCrop.ts';
import './team-editor.css';
import './team-basic-upload.css';

const AvatarCropDialog = lazy(() => import('../AvatarCropDialog.tsx'));
const clip = (value: string, max: number) => [...value].slice(0, max).join('');
const length = (value: string) => [...value].length;

type PasteHandler = (files: File[]) => void;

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
  /** Create mode: banner master for the optional section (the drawer decodes and opens the dual crop). */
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

interface AvatarFieldProps {
  draft: TeamEditorDraft;
  previewName: string;
  iconUrl?: string | undefined;
  disabled: boolean;
  onPatch: (patch: Partial<TeamEditorDraft>) => void;
  registerPasteHandler?: ((handler: PasteHandler | null) => void) | undefined;
}

/** 1:1 icon: click / drop (on the uploader or the preview) / paste, then crop before it replaces the icon. */
function AvatarField({ draft, previewName, iconUrl, disabled, onPatch, registerPasteHandler }: AvatarFieldProps) {
  const { t } = useWorkspaceMessages();
  const chooserRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const intake = useAvatarCropIntake(draft.iconFile, file => onPatch({ iconFile: file }));
  const blocked = disabled || intake.decoding;
  const hasIcon = Boolean(draft.iconFile || draft.iconPath);
  const routed = useRef<PasteHandler>(() => {});
  routed.current = files => { if (!blocked && files[0]) void intake.pick(files[0]); };

  useEffect(() => {
    if (!registerPasteHandler) return;
    registerPasteHandler(files => routed.current(files));
    return () => registerPasteHandler(null);
  }, [registerPasteHandler]);

  function dragOver(event: DragEvent<HTMLButtonElement>) {
    if (classifyDrag(event.dataTransfer.types, null) !== 'external-files') return;
    event.preventDefault();
    event.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
    if (!blocked) setDragging(true);
  }

  function drop(event: DragEvent<HTMLButtonElement>) {
    if (classifyDrag(event.dataTransfer.types, null) !== 'external-files') return;
    event.preventDefault();
    setDragging(false);
    if (blocked) return;
    const plan = planImageIntake(Array.from(event.dataTransfer.files), { remaining: 1, multiple: false });
    if (plan.accepted[0]) void intake.pick(plan.accepted[0]); else intake.fail(plan.notice);
  }

  const previewLabel = intake.canRecrop ? t('teamIconRecrop') : hasIcon ? t('teamIconReplace') : t('teamIconUpload');
  return (
    <div className="team-field">
      <span className="team-field-label">{t('teamIconFieldLabel')}</span>
      <div className="team-icon-row team-basic-avatar-row">
        <button type="button" className="team-basic-avatar-hit" data-dragging={dragging || undefined}
          aria-disabled={blocked || undefined} aria-label={previewLabel} title={t('teamIconTitleWithDrop', { label: previewLabel })}
          onClick={() => { if (blocked) return; if (intake.canRecrop) intake.recrop(); else chooserRef.current?.click(); }}
          onDragOver={dragOver} onDragLeave={() => setDragging(false)} onDrop={drop}>
          <TeamAvatar name={previewName} palette={draft.palette} iconInitial={draft.iconInitial} imageUrl={iconUrl} size="lg" />
          <span className="team-basic-avatar-badge" aria-hidden="true">
            {intake.canRecrop ? <Crop size={12} /> : <ImagePlus size={12} />}
          </span>
        </button>
        <div className="team-basic-avatar-intake">
          <ImageUpload compact chooserRef={chooserRef} disabled={blocked} onFile={file => intake.pick(file)}
            dropLabel={intake.decoding ? t('teamIconDropReading') : hasIcon ? t('teamIconDropReplace') : t('teamIconDropUpload')} />
          {hasIcon ? (
            <div className="team-inline">
              {intake.canRecrop ? (
                <button type="button" className="team-text-btn" disabled={blocked} onClick={intake.recrop}>
                  <Crop size={13} aria-hidden="true" />{t('teamRecropBtn')}
                </button>
              ) : null}
              <button type="button" className="team-text-btn" data-tone="danger" disabled={blocked}
                onClick={() => { intake.forget(); onPatch({ iconFile: null, iconPath: null }); }}>
                <Trash2 size={13} aria-hidden="true" />{t('teamRemoveAvatarBtn')}
              </button>
            </div>
          ) : null}
        </div>
      </div>
      {intake.error ? <p className="team-notice" data-tone="error" role="alert">{intake.error}</p> : null}
      <p className="team-field-hint">{t('teamIconHint')}</p>
      {intake.pending ? (
        <Suspense fallback={null}>
          <AvatarCropDialog open source={intake.pending.source} initialState={intake.pending.initial}
            onOpenChange={next => { if (!next) intake.close(); }} onConfirm={intake.confirm} />
        </Suspense>
      ) : null}
    </div>
  );
}

export default function TeamBasicTab({
  mode, draft, iconUrl, bannerUrl, disabled = false, identityLocked = false, onPatch,
  onPickBanner, onRecropBanner, bannerDecoding = false, bannerError, registerPasteHandler,
}: TeamBasicTabProps) {
  const { t, locale } = useWorkspaceMessages();
  const { copiedKey, copy } = useCopyFeedback();
  const ids = { name: useId(), display: useId(), slug: useId(), slugHint: useId(), code: useId(), initial: useId(), summary: useId() };
  const previewName = draft.name.trim() || t('teamNewFallbackName');
  const slugInspection = inspectSlugInput(draft.slug);
  const slugInvalid = slugInspection.status !== 'empty' && slugInspection.status !== 'valid';
  const slugPreviewUrl = slugInspection.status === 'valid'
    ? buildCleanWorkspaceUrl({ teamKey: slugInspection.normalized })
    : '';

  return (
    <div className="team-editor-split">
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
          {slugPreviewUrl && (
            <SlugLivePreviewBar
              fullUrl={slugPreviewUrl}
              slug={slugInspection.normalized}
              copied={copiedKey === 'team-slug-bar'}
              onCopy={() => { void copy('team-slug-bar', slugPreviewUrl); }}
            />
          )}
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
          <legend>{t('teamPaletteLegend')}</legend>
          <div className="team-swatches">
            {TEAM_PALETTES.map(palette => (
              <button key={palette} type="button" className="team-palette-swatch" data-palette={palette}
                aria-pressed={draft.palette === palette} disabled={disabled} onClick={() => onPatch({ palette })}>
                <span className="team-swatch-dot" aria-hidden="true">{draft.palette === palette ? <Check size={12} /> : null}</span>
                <span>{workspaceTeamPaletteLabel(palette, locale)}</span>
              </button>
            ))}
          </div>
        </fieldset>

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

        <AvatarField draft={draft} previewName={previewName} iconUrl={iconUrl} disabled={disabled} onPatch={onPatch}
          registerPasteHandler={registerPasteHandler} />

        {mode === 'create' && onPickBanner ? (
          <CreateBannerSection draft={draft} bannerUrl={bannerUrl} decoding={bannerDecoding} error={bannerError}
            disabled={disabled} onPickBanner={onPickBanner} onRecropBanner={onRecropBanner} onPatch={onPatch} />
        ) : null}
      </div>

      <aside className="team-editor-preview" aria-label={t('teamCardPreviewAria')}>
        <span className="team-field-label">{t('teamLivePreviewLabel')}</span>
        <div className="team-card team-card--preview" data-palette={draft.palette}>
          <div className="team-card-media">
            <TeamArtwork palette={draft.palette} motif={draft.bannerMotif} code={draft.shortCode} crop={draft.bannerCrop}
              imageUrl={bannerUrl} />
          </div>
          <div className="team-card-body">
            <TeamAvatar name={previewName} palette={draft.palette} iconInitial={draft.iconInitial} imageUrl={iconUrl}
              size="lg" className="team-card-icon" />
            <div className="team-card-head">
              <h3 className="team-card-title">{previewName}</h3>
              <TeamCodeTag code={draft.shortCode} />
            </div>
            <p className="team-card-summary">{draft.summary.trim() || t('teamSummaryFallback')}</p>
          </div>
        </div>
      </aside>
    </div>
  );
}
