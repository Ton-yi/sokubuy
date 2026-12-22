import { useRef, useState, type DragEvent } from 'react';
import { Crop, ImagePlus, Monitor, RotateCcw, Smartphone } from 'lucide-react';
import { classifyDrag, planImageIntake } from '../../lib/image-drop-routing.ts';
import type { TeamEditorDraft } from '../../lib/team-editor-flow.ts';
import { useWorkspaceMessages, workspaceTeamMotifLabel, type WorkspaceMessageKey } from '../../i18n/workspace.ts';
import ImageUpload from '../ImageUpload.tsx';
import { TeamArtwork } from './TeamBrandVisuals.tsx';
import { useRegisteredPasteHandler, type PasteHandlerRegistrar } from './useTeamPasteRegistration.ts';
import './team-editor.css';

export const TEAM_BANNER_ACCEPT = 'image/jpeg,image/png,image/webp';

type PreviewKind = 'desktop' | 'mobile';
const PREVIEWS: readonly {
  kind: PreviewKind; aspect: 'landscape' | 'portrait'; labelKey: WorkspaceMessageKey; captionKey: WorkspaceMessageKey; Icon: typeof Monitor;
}[] = [
  { kind: 'desktop', aspect: 'landscape', labelKey: 'teamBannerDesktopPreviewLabel', captionKey: 'dualCropLandscape', Icon: Monitor },
  { kind: 'mobile', aspect: 'portrait', labelKey: 'teamBannerMobilePreviewLabel', captionKey: 'dualCropPortrait', Icon: Smartphone },
];

export interface TeamBannerTabProps {
  draft: TeamEditorDraft;
  /** Local object URL for a picked master, or the signed URL of the saved banner. */
  bannerUrl?: string | undefined;
  decoding?: boolean | undefined;
  error?: string | undefined;
  disabled?: boolean | undefined;
  onPickFile: (file: File) => void;
  onRecrop: () => void;
  onReset: () => void;
  /** Drawer-level Ctrl+V routing: receives this tab's image handler on mount, `null` on unmount. */
  registerPasteHandler?: PasteHandlerRegistrar | undefined;
}

/** First image of an intake, or the reason there is none. */
function firstImage(files: readonly File[]): { file?: File; notice: string } {
  const plan = planImageIntake(files, { remaining: 1, multiple: true });
  return { file: plan.accepted[0], notice: plan.accepted.length ? '' : plan.notice };
}

/** Dual-ratio banner tab: 16:9 desktop + 9:16 mobile previews driven by one master image and crop. */
export default function TeamBannerTab({
  draft, bannerUrl, decoding = false, error, disabled = false, onPickFile, onRecrop, onReset, registerPasteHandler,
}: TeamBannerTabProps) {
  const { t, locale } = useWorkspaceMessages();
  const chooserRef = useRef<HTMLInputElement | null>(null);
  const [dropKind, setDropKind] = useState<PreviewKind | null>(null);
  const [localError, setLocalError] = useState('');
  const hasCustom = Boolean(draft.bannerFile || draft.bannerPath);
  const canRecrop = hasCustom && Boolean(bannerUrl);
  const blocked = disabled || decoding;

  function take(files: readonly File[]) {
    if (blocked) return;
    const { file, notice } = firstImage(files);
    setLocalError(notice);
    if (file) onPickFile(file);
  }

  useRegisteredPasteHandler(registerPasteHandler, take);

  function activate() {
    if (blocked) return;
    // A saved/picked master re-opens the dual crop; otherwise the preview acts as the file chooser.
    if (canRecrop) onRecrop();
    else chooserRef.current?.click();
  }

  function dragOver(event: DragEvent<HTMLButtonElement>, kind: PreviewKind) {
    if (classifyDrag(event.dataTransfer.types, null) !== 'external-files') return;
    event.preventDefault();
    event.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
    if (!blocked && dropKind !== kind) setDropKind(kind);
  }

  function dragLeave(event: DragEvent<HTMLButtonElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropKind(null);
  }

  function drop(event: DragEvent<HTMLButtonElement>) {
    if (classifyDrag(event.dataTransfer.types, null) !== 'external-files') return;
    event.preventDefault();
    setDropKind(null);
    take(Array.from(event.dataTransfer.files));
  }

  const action = canRecrop ? t('teamBannerActionRecrop') : hasCustom ? t('teamBannerActionReplace') : t('teamBannerActionPick');
  const shownError = error || localError;

  return (
    <div className="team-banner-tab">
      <div className="team-banner-previews">
        {PREVIEWS.map(preview => {
          const active = dropKind === preview.kind;
          const caption = t(preview.captionKey);
          return (
            <figure key={preview.kind} className="team-banner-preview" data-aspect={preview.aspect}>
              <button type="button" className="team-banner-hit" data-banner-preview={preview.kind}
                data-drop-active={active ? 'true' : undefined} aria-disabled={blocked || undefined}
                aria-label={t('teamBannerPreviewAria', { action, caption })}
                onClick={activate} onDragOver={event => dragOver(event, preview.kind)} onDragLeave={dragLeave} onDrop={drop}>
                <TeamArtwork palette={draft.palette} motif={draft.bannerMotif} code={draft.shortCode} crop={draft.bannerCrop}
                  aspect={preview.aspect} imageUrl={hasCustom ? bannerUrl : undefined} label={t(preview.labelKey)} />
                <span className="team-banner-hit-cue" aria-hidden="true">
                  {canRecrop ? <Crop size={12} /> : <ImagePlus size={12} />}
                  {active ? t('teamBannerDropRelease') : canRecrop ? t('teamBannerClickRecrop') : t('teamBannerClickPick')}
                </span>
              </button>
              <figcaption><preview.Icon size={13} aria-hidden="true" />{caption}</figcaption>
            </figure>
          );
        })}
      </div>

      <p className="team-field-hint">
        {hasCustom
          ? draft.bannerFile ? t('teamBannerPendingSave') : t('teamBannerUsingSaved')
          : t('teamBannerUsingMotif', { motif: workspaceTeamMotifLabel(draft.bannerMotif, locale) })}
        {canRecrop ? t('teamBannerDescWithRecrop') : t('teamBannerDescWithPick')}
      </p>

      <ImageUpload compact className="team-banner-upload" accept={TEAM_BANNER_ACCEPT} disabled={blocked} chooserRef={chooserRef}
        dropLabel={decoding ? t('teamIconDropReading') : hasCustom ? t('teamBannerDropReplace') : t('teamCreateBannerDropUpload')}
        onFile={file => { setLocalError(''); onPickFile(file); }} />

      {hasCustom ? (
        <div className="team-inline">
          <button type="button" className="team-text-btn" disabled={blocked || !bannerUrl} onClick={onRecrop}>
            <Crop size={13} aria-hidden="true" />{t('teamRecropBtn')}
          </button>
          <button type="button" className="team-text-btn" data-tone="danger" disabled={blocked} onClick={onReset}>
            <RotateCcw size={13} aria-hidden="true" />{t('teamBannerResetMotif')}
          </button>
        </div>
      ) : null}
      {shownError ? <p className="team-notice" data-tone="error" role="alert">{shownError}</p> : null}
    </div>
  );
}
