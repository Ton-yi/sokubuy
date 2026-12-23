import { useEffect } from 'react';
import { Crop, ImagePlus, Trash2 } from 'lucide-react';
import type { DualAspectBannerCrop } from '../../lib/dual-aspect-crop.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import { Button } from '../../ui/index.ts';
import { EventBannerArt, useEventBannerPicker } from '../EventBannerCropDialog.tsx';
import { formatFileSize } from './ActivityCreateHelpers.tsx';

/**
 * Activity name input with the banner upload folded into it: an image button sits inside the
 * field, and the field itself accepts dropped or pasted images. Nothing extra renders until an
 * image has been cropped; then a compact 16:9 preview strip appears below. The preview object
 * URL is owned by the wizard so header, this strip and the review card share a single URL.
 */
export function ActivityNameWithBanner({
  teamId, value, onChange, disabled, invalid, bannerFile, bannerCrop, previewUrl, onBannerFileChange, onBannerCropChange,
}: {
  teamId: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  invalid: boolean;
  bannerFile: File | null;
  bannerCrop: DualAspectBannerCrop | null;
  previewUrl: string | null;
  onBannerFileChange?: ((file: File | null) => void) | undefined;
  onBannerCropChange?: ((crop: DualAspectBannerCrop | null) => void) | undefined;
}) {
  const { t } = useWorkspaceMessages();
  const uploadEnabled = Boolean(onBannerFileChange);
  const picker = useEventBannerPicker({
    disabled: disabled || !uploadEnabled,
    onCropped: file => { onBannerFileChange?.(file); onBannerCropChange?.(null); },
    onDualCropped: onBannerCropChange
      ? ({ file, crop }) => { onBannerFileChange?.(file); onBannerCropChange(crop); }
      : undefined,
    previewTitle: value.trim() || t('actBannerPreviewFallback'),
  });
  const resetPicker = picker.reset;
  useEffect(() => { if (!bannerFile) resetPicker(); }, [bannerFile]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="activity-panel-field activity-create-name-field">
      <label htmlFor="activity-create-name">{t('actNameLabel')}</label>
      <div className="activity-name-upload" data-dragging={picker.dragging || undefined}
        {...(uploadEnabled ? { onPaste: picker.onPaste, ...picker.dropHandlers } : {})}>
        <input id="activity-create-name" type="text" required maxLength={200}
          placeholder={t('actNamePlaceholder')}
          value={value} disabled={disabled}
          aria-invalid={invalid || undefined}
          onChange={event => onChange(event.currentTarget.value)} />
        {uploadEnabled && (
          <button type="button" className="activity-name-upload-btn" data-active={bannerFile ? '' : undefined}
            disabled={disabled || picker.decoding}
            aria-label={bannerFile ? t('actBannerReplaceAria') : t('actBannerAddAria')}
            title={t('actBannerAddTitle')}
            onClick={picker.openPicker}>
            <ImagePlus size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {picker.error && <p className="activity-panel-alert" role="alert">{picker.error}</p>}
      {bannerFile && previewUrl && (
        <div className="activity-banner-staged">
          <EventBannerArt eventId={teamId || 'draft'} name={value || t('bannerFallbackEventName')} url={previewUrl} crop={bannerCrop}
            size="thumb" className="activity-banner-staged-thumb" />
          <span className="activity-banner-staged-text">
            <strong>{t('actBannerReadyTitle')}</strong>
            <small className="ui-num">
              {t('actBannerReadyMeta', { aspect: bannerCrop ? '16:9 ＋ 9:16' : '16:9', size: formatFileSize(bannerFile.size) })}
            </small>
          </span>
          <span className="activity-banner-staged-actions">
            {picker.hasSource && (
              <Button variant="ghost" size="sm" scene="crisp" disabled={disabled} onClick={picker.reopenCrop}>
                <Crop size={13} aria-hidden="true" />{t('teamRecropBtn')}
              </Button>
            )}
            <Button variant="ghost" size="sm" scene="crisp" disabled={disabled}
              onClick={() => { onBannerFileChange?.(null); onBannerCropChange?.(null); picker.reset(); }}>
              <Trash2 size={13} aria-hidden="true" />{t('commonRemove')}
            </Button>
          </span>
        </div>
      )}
      {picker.elements}
    </div>
  );
}
