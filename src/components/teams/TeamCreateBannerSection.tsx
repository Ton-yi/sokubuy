import { useState, type DragEvent } from 'react';
import { Check, ChevronDown, Crop, Monitor, Smartphone, Trash2 } from 'lucide-react';
import { classifyDrag, planImageIntake } from '../../lib/image-drop-routing.ts';
import type { TeamEditorDraft } from '../../lib/team-editor-flow.ts';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../../i18n/workspace.ts';
import ImageUpload from '../ImageUpload.tsx';
import { TeamArtwork } from './TeamBrandVisuals.tsx';

const ASPECTS: readonly { aspect: 'landscape' | 'portrait'; labelKey: WorkspaceMessageKey; Icon: typeof Monitor }[] = [
  { aspect: 'landscape', labelKey: 'dualCropLandscape', Icon: Monitor },
  { aspect: 'portrait', labelKey: 'dualCropPortrait', Icon: Smartphone },
];

export interface CreateBannerSectionProps {
  draft: TeamEditorDraft;
  bannerUrl?: string | undefined;
  decoding?: boolean | undefined;
  error?: string | undefined;
  disabled?: boolean | undefined;
  onPickBanner: (file: File) => void;
  onRecropBanner?: (() => void) | undefined;
  onPatch: (patch: Partial<TeamEditorDraft>) => void;
}

/** Create-only shortcut: one master cropped to 16:9 + 9:16 by the drawer, saved right after the team exists. */
export function CreateBannerSection({
  draft, bannerUrl, decoding = false, error, disabled = false, onPickBanner, onRecropBanner, onPatch,
}: CreateBannerSectionProps) {
  const { t } = useWorkspaceMessages();
  const [dragging, setDragging] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const blocked = disabled || decoding;
  const hasBanner = Boolean(draft.bannerFile || draft.bannerPath);
  const canRecrop = hasBanner && Boolean(bannerUrl && onRecropBanner) && !blocked;

  function dragOver(event: DragEvent<HTMLButtonElement>, aspect: string) {
    if (classifyDrag(event.dataTransfer.types, null) !== 'external-files') return;
    event.preventDefault();
    event.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
    if (!blocked) setDragging(aspect);
  }

  function drop(event: DragEvent<HTMLButtonElement>) {
    if (classifyDrag(event.dataTransfer.types, null) !== 'external-files') return;
    event.preventDefault();
    setDragging(null);
    if (blocked) return;
    const plan = planImageIntake(Array.from(event.dataTransfer.files), { remaining: 1, multiple: false });
    setNotice(plan.accepted.length ? '' : plan.notice);
    if (plan.accepted[0]) onPickBanner(plan.accepted[0]);
  }

  const message = notice || error;
  return (
    <details className="team-basic-banner">
      <summary className="team-basic-banner-summary">
        <ChevronDown size={14} aria-hidden="true" className="team-basic-banner-chevron" />
        <span>{t('teamCreateBannerSummary')}</span>
        {hasBanner ? <span className="team-basic-banner-badge"><Check size={11} aria-hidden="true" />{t('teamCreateBannerCroppedBadge')}</span> : null}
      </summary>
      <div className="team-basic-banner-body">
        <p className="team-field-hint">{t('teamCreateBannerHint')}</p>
        <ImageUpload compact disabled={blocked} onFile={file => { setNotice(''); onPickBanner(file); }}
          dropLabel={decoding ? t('teamIconDropReading') : hasBanner ? t('teamCreateBannerDropReplace') : t('teamCreateBannerDropUpload')} />
        {hasBanner ? <>
          <div className="team-basic-banner-previews">
            {ASPECTS.map(({ aspect, labelKey, Icon }) => {
              const label = t(labelKey);
              return (
                <button key={aspect} type="button" className="team-basic-banner-preview" data-aspect={aspect}
                  data-dragging={dragging === aspect || undefined} aria-disabled={!canRecrop || undefined}
                  aria-label={t('teamCreateBannerRecropAria', { label })} title={t('teamCreateBannerRecropTitle')}
                  onClick={() => { if (canRecrop) onRecropBanner?.(); }}
                  onDragOver={event => dragOver(event, aspect)} onDragLeave={() => setDragging(null)} onDrop={drop}>
                  <TeamArtwork palette={draft.palette} motif={draft.bannerMotif} code={draft.shortCode} crop={draft.bannerCrop}
                    aspect={aspect} imageUrl={bannerUrl} />
                  <span className="team-basic-banner-caption"><Icon size={12} aria-hidden="true" />{label}</span>
                </button>
              );
            })}
          </div>
          <div className="team-inline">
            <button type="button" className="team-text-btn" disabled={!canRecrop} onClick={() => onRecropBanner?.()}>
              <Crop size={13} aria-hidden="true" />{t('teamRecropBtn')}
            </button>
            <button type="button" className="team-text-btn" data-tone="danger" disabled={blocked}
              onClick={() => { setNotice(''); onPatch({ bannerFile: null, bannerPath: null, bannerCrop: null }); }}>
              <Trash2 size={13} aria-hidden="true" />{t('teamRemoveBannerBtn')}
            </button>
          </div>
        </> : null}
        {message ? <p className="team-notice" data-tone="error" role="alert">{message}</p> : null}
      </div>
    </details>
  );
}
