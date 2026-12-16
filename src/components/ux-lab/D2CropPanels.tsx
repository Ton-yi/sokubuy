import type { ChangeEvent } from 'react';
import { ImagePlus, Monitor, Smartphone, X } from 'lucide-react';
import type { DualAspectBannerCrop, ImageAspectSize } from '../../lib/ux-lab-crop.ts';
import type { UxLabArtworkMotif, UxLabPalette } from '../../lib/ux-lab-types.ts';
import { EventArtwork } from './EventArtwork.tsx';
import { motifMessageKey } from './d2-media.ts';
import { useUxLabI18n } from './i18n.ts';

export type CropMode = 'landscape' | 'portrait';
export const CROP_MODES: readonly CropMode[] = ['landscape', 'portrait'];
export const CROP_RATIO_LABEL: Record<CropMode, string> = { landscape: '16:9', portrait: '9:16' };
const SAMPLE_MOTIFS: readonly UxLabArtworkMotif[] = ['comiket', 'comitia', 'vocalo'];

const fixed = (value: number) => value.toFixed(3);

export interface CropLivePreviewsProps {
  mode: CropMode;
  crop: DualAspectBannerCrop;
  palette: UxLabPalette;
  motif: UxLabArtworkMotif;
  code: string;
  customUrl?: string;
  title: string;
  meta?: string;
}

/** Desktop 16:9 grid card + phone 9:16 list row, both re-rendered on every drag frame. */
export function CropLivePreviews({ mode, crop, palette, motif, code, customUrl, title, meta }: CropLivePreviewsProps) {
  const { t } = useUxLabI18n();
  const art = { motif, palette, code, crop, customUrl };
  const body = (
    <div className="ux-crop-pv-body">
      <strong>{title}</strong>
      {meta ? <span>{meta}</span> : null}
    </div>
  );
  return (
    <aside className="ux-crop-side">
      <figure className="ux-crop-pv" data-active={mode === 'landscape' ? 'true' : 'false'}>
        <figcaption><Monitor size={14} aria-hidden="true" />{t('d2.crop.previewDesktop')}</figcaption>
        <div className="ux-crop-pv-card">
          <EventArtwork {...art} aspect="landscape" />
          {body}
        </div>
      </figure>
      <figure className="ux-crop-pv" data-active={mode === 'portrait' ? 'true' : 'false'}>
        <figcaption><Smartphone size={14} aria-hidden="true" />{t('d2.crop.previewMobile')}</figcaption>
        <div className="ux-crop-pv-row">
          <div className="ux-crop-pv-thumb"><EventArtwork {...art} aspect="portrait" /></div>
          {body}
        </div>
      </figure>
      <div className="ux-crop-coords">
        <span className="ux-label">{t('d2.crop.coordsTitle')}</span>
        <dl>
          {CROP_MODES.map(item => (
            <div key={item} data-active={item === mode ? 'true' : 'false'}>
              <dt>{CROP_RATIO_LABEL[item]}</dt>
              <dd className="ux-num">
                x {fixed(crop[item].x)} · y {fixed(crop[item].y)} · w {fixed(crop[item].width)} · h {fixed(crop[item].height)}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </aside>
  );
}

export interface CropSourcePickerProps {
  palette: UxLabPalette;
  motif: UxLabArtworkMotif;
  code: string;
  customUrl?: string;
  size: ImageAspectSize;
  canUpload: boolean;
  onPickSample: (motif: UxLabArtworkMotif) => void;
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onRemoveCustom: () => void;
}

/** Three doujin-event sample masters, local upload, and the current source size readout. */
export function CropSourcePicker({
  palette,
  motif,
  code,
  customUrl,
  size,
  canUpload,
  onPickSample,
  onFile,
  onRemoveCustom,
}: CropSourcePickerProps) {
  const { t } = useUxLabI18n();
  return (
    <div className="ux-crop-sources">
      <span className="ux-label">{t('d2.crop.sampleSwitch')}</span>
      <div className="ux-crop-samples">
        {SAMPLE_MOTIFS.map(item => (
          <button
            key={item}
            type="button"
            className="ux-crop-sample"
            aria-pressed={!customUrl && motif === item}
            onClick={() => onPickSample(item)}
          >
            <EventArtwork motif={item} palette={palette} code={code} aspect="source" />
            <span>{t(motifMessageKey(item))}</span>
          </button>
        ))}
      </div>
      <div className="ux-crop-upload-row">
        {canUpload ? (
          <label className="ux-btn ux-d2-upload">
            <ImagePlus size={15} aria-hidden="true" />
            <span>{t('d2.crop.uploadSource')}</span>
            <input type="file" accept="image/*" className="ux-visually-hidden" onChange={onFile} />
          </label>
        ) : null}
        {customUrl ? (
          <button type="button" className="ux-btn ux-btn--ghost" onClick={onRemoveCustom}>
            <X size={15} aria-hidden="true" />
            <span>{t('d2.crop.removeUpload')}</span>
          </button>
        ) : null}
        <span className="ux-crop-size ux-num">{t('d2.crop.sourceSize', { width: size.width, height: size.height })}</span>
      </div>
    </div>
  );
}
