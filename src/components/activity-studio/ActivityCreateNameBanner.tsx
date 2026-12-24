import { useEffect } from 'react';
import { Check, Crop, ImagePlus, Trash2 } from 'lucide-react';
import type { DualAspectBannerCrop } from '../../lib/dual-aspect-crop.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import { Button } from '../../ui/index.ts';
import { EventBannerArt, useEventBannerPicker } from '../EventBannerCropDialog.tsx';
import { formatFileSize } from './ActivityCreateHelpers.tsx';
import { pickCopy } from './ActivityCreateSlugField.tsx';

const COVER_COPY = {
  zh: { untitled: '填写活动名称后显示在这里', upload: '创建活动后自动上传' },
  ja: { untitled: 'イベント名を入力すると、ここに表示されます', upload: 'イベント作成後に自動でアップロード' },
  en: { untitled: 'The event name will appear here', upload: 'Uploads after the event is created' },
};

/**
 * Activity name input with the banner upload folded into it: an image button sits inside the
 * field, and the field itself accepts dropped or pasted images. Nothing extra renders until an
 * image has been cropped; then a cover strip shows both crops next to the event name. The preview
 * object URL is owned by the wizard so header, this strip and the review card share a single URL.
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
  const { t, locale } = useWorkspaceMessages();
  const copy = pickCopy(locale, COVER_COPY);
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

  const art = { eventId: teamId || 'draft', name: value || t('bannerFallbackEventName'), url: previewUrl, crop: bannerCrop };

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
        <div className="esu-cover esu-enter">
          <div className="esu-cover-art">
            <EventBannerArt {...art} size="thumb" className="esu-cover-wide" />
            {bannerCrop && <EventBannerArt {...art} size="thumb" ratio="portrait" className="esu-cover-tall" />}
          </div>
          <div className="esu-cover-body">
            <span className="esu-cover-meta">
              <span className="esu-cover-ratio ui-num">{bannerCrop ? '16:9 ＋ 9:16' : '16:9'}</span>
              <span className="esu-cover-ready"><Check size={12} strokeWidth={3} aria-hidden="true" />{t('actBannerReadyTitle')}</span>
            </span>
            <strong className="esu-cover-title" data-empty={value.trim() ? undefined : ''}>{value.trim() || copy.untitled}</strong>
            <small className="ui-num">{formatFileSize(bannerFile.size)} · {copy.upload}</small>
            <span className="esu-cover-actions">
              {picker.hasSource && (
                <Button variant="secondary" size="sm" scene="crisp" disabled={disabled} onClick={picker.reopenCrop}>
                  <Crop size={13} aria-hidden="true" />{t('teamRecropBtn')}
                </Button>
              )}
              <Button variant="ghost" size="sm" scene="crisp" disabled={disabled}
                onClick={() => { onBannerFileChange?.(null); onBannerCropChange?.(null); picker.reset(); }}>
                <Trash2 size={13} aria-hidden="true" />{t('commonRemove')}
              </Button>
            </span>
          </div>
        </div>
      )}
      {picker.elements}
    </div>
  );
}
