import { useId, type ChangeEvent } from 'react';
import { ImagePlus, Undo2 } from 'lucide-react';
import type { UxLabTeam } from '../../lib/ux-lab-types.ts';
import { EventArtwork } from './EventArtwork.tsx';
import { RoleBadge, TeamBanner, TeamIcon } from './D2TeamParts.tsx';
import { D2_MOTIFS, D2_PALETTES, motifMessageKey, paletteMessageKey, type MediaSession } from './d2-media.ts';
import { useUxLabI18n } from './i18n.ts';

export interface D2BasicStepProps {
  draft: UxLabTeam;
  patch: (partial: Partial<UxLabTeam>) => void;
  nameError: boolean;
  autoFocusName: boolean;
  media: MediaSession;
  /** Parent measures the upload, swaps the banner URL and resets both crop frames. */
  onBannerFile: (file: File) => void;
  onBannerReset: () => void;
}

function takeFile(event: ChangeEvent<HTMLInputElement>): File | undefined {
  const file = event.target.files?.[0];
  event.target.value = '';
  return file;
}

/** Step 1 · name / code / summary on the left, live brand card + icon + banner style on the right. */
export function D2BasicStep({ draft, patch, nameError, autoFocusName, media, onBannerFile, onBannerReset }: D2BasicStepProps) {
  const { t, locale } = useUxLabI18n();
  const uid = useId();
  const summary = locale === 'ja' ? draft.summaryJa : draft.summaryZh;

  const onIconFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = takeFile(event);
    const url = file ? media.create(file) : undefined;
    if (!url) return;
    media.release(draft.iconCustomUrl);
    patch({ iconCustomUrl: url });
  };

  const clearIcon = () => {
    media.release(draft.iconCustomUrl);
    patch({ iconCustomUrl: undefined });
  };

  return (
    <div className="ux-d2-basic">
      <div className="ux-d2-fields">
        <div className="ux-field">
          <label className="ux-label" htmlFor={`${uid}-name`}>
            {t('d2.editor.nameLabel')} <em className="ux-d2-req" aria-hidden="true">*</em>
          </label>
          <input
            id={`${uid}-name`}
            className="ux-input"
            value={draft.name}
            maxLength={40}
            required
            aria-invalid={nameError}
            aria-describedby={nameError ? `${uid}-name-error` : undefined}
            placeholder={t('d2.editor.namePlaceholder')}
            data-autofocus={autoFocusName ? '' : undefined}
            onChange={event => patch({ name: event.target.value })}
          />
          {nameError ? <p className="ux-error" id={`${uid}-name-error`} role="alert">{t('d2.editor.nameRequired')}</p> : null}
        </div>
        <div className="ux-field">
          <label className="ux-label" htmlFor={`${uid}-code`}>{t('d2.editor.shortCodeLabel')}</label>
          <input
            id={`${uid}-code`}
            className="ux-input ux-d2-code-input"
            value={draft.shortCode}
            maxLength={6}
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="WGN"
            onChange={event => patch({ shortCode: event.target.value.toUpperCase().replace(/\s+/g, '') })}
          />
        </div>
        <div className="ux-field">
          <label className="ux-label" htmlFor={`${uid}-summary`}>{t('d2.editor.summaryLabel')}</label>
          <input
            id={`${uid}-summary`}
            className="ux-input"
            value={summary}
            maxLength={80}
            onChange={event => patch(locale === 'ja' ? { summaryJa: event.target.value } : { summaryZh: event.target.value })}
          />
        </div>
        <div className="ux-field">
          <span className="ux-label">{t('d2.editor.paletteLabel')}</span>
          <div className="ux-tone-row" role="group" aria-label={t('d2.editor.paletteLabel')}>
            {D2_PALETTES.map(palette => (
              <button
                key={palette}
                type="button"
                className="ux-tone-swatch"
                data-tone={palette}
                aria-pressed={draft.palette === palette}
                aria-label={t(paletteMessageKey(palette))}
                title={t(paletteMessageKey(palette))}
                onClick={() => patch({ palette })}
              />
            ))}
          </div>
        </div>
        <div className="ux-field">
          <span className="ux-label">{t('d2.editor.iconLabel')}</span>
          <div className="ux-d2-icon-row">
            <TeamIcon team={draft} size="xl" />
            <div className="ux-d2-icon-tools">
              <input
                className="ux-input"
                value={draft.iconInitial}
                disabled={Boolean(draft.iconCustomUrl)}
                aria-label={t('d2.editor.iconInitialLabel')}
                placeholder={t('d2.editor.iconInitialLabel')}
                onChange={event => patch({ iconInitial: [...event.target.value.trim()].slice(0, 2).join('') })}
              />
              <div className="ux-d2-inline">
                <label className="ux-btn ux-d2-upload">
                  <ImagePlus size={15} aria-hidden="true" />
                  <span>{t('d2.editor.iconUpload')}</span>
                  <input type="file" accept="image/*" className="ux-visually-hidden" onChange={onIconFile} />
                </label>
                {draft.iconCustomUrl ? (
                  <button type="button" className="ux-btn ux-btn--ghost" onClick={clearIcon}>
                    <Undo2 size={15} aria-hidden="true" />
                    <span>{t('d2.editor.useDefault')}</span>
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="ux-d2-brand" data-tone={draft.palette}>
        <span className="ux-label">{t('d2.editor.previewLabel')}</span>
        <div className="ux-d2-brand-preview">
          <TeamBanner team={draft} />
          <RoleBadge role={draft.role} className="ux-d2-card-role" />
          <TeamIcon team={draft} size="lg" className="ux-d2-brand-icon" />
        </div>
        <div className="ux-field">
          <span className="ux-label">{t('d2.editor.bannerLabel')} · {t('d2.editor.motifLabel')}</span>
          <div className="ux-d2-motifs" role="group" aria-label={t('d2.editor.motifLabel')}>
            {D2_MOTIFS.map(motif => (
              <button
                key={motif}
                type="button"
                className="ux-d2-motif"
                aria-pressed={!draft.bannerCustomUrl && draft.motif === motif}
                onClick={() => {
                  patch({ motif });
                  if (draft.bannerCustomUrl) onBannerReset();
                }}
              >
                <EventArtwork motif={motif} palette={draft.palette} code={draft.shortCode} aspect="landscape" />
                <span>{t(motifMessageKey(motif))}</span>
              </button>
            ))}
          </div>
          <div className="ux-d2-inline">
            <label className="ux-btn ux-d2-upload">
              <ImagePlus size={15} aria-hidden="true" />
              <span>{t('d2.editor.bannerUpload')}</span>
              <input
                type="file"
                accept="image/*"
                className="ux-visually-hidden"
                onChange={event => {
                  const file = takeFile(event);
                  if (file) onBannerFile(file);
                }}
              />
            </label>
            {draft.bannerCustomUrl ? (
              <button type="button" className="ux-btn ux-btn--ghost" onClick={onBannerReset}>
                <Undo2 size={15} aria-hidden="true" />
                <span>{t('d2.editor.useDefault')}</span>
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

export default D2BasicStep;
