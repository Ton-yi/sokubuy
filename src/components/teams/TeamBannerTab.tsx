import { useId, type ChangeEvent } from 'react';
import { Crop, ImagePlus, Monitor, RotateCcw, Smartphone } from 'lucide-react';
import type { TeamEditorDraft } from '../../lib/team-editor-flow.ts';
import { TEAM_MOTIF_LABELS, TeamArtwork } from './TeamBrandVisuals.tsx';
import './team-editor.css';

export const TEAM_BANNER_ACCEPT = 'image/jpeg,image/png,image/webp';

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
}

/** Dual-ratio banner tab: 16:9 desktop + 9:16 mobile previews driven by one master image and crop. */
export default function TeamBannerTab({ draft, bannerUrl, decoding = false, error, disabled = false, onPickFile, onRecrop, onReset }: TeamBannerTabProps) {
  const inputId = useId();
  const hasCustom = Boolean(draft.bannerFile || draft.bannerPath);
  const blocked = disabled || decoding;

  function pick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) onPickFile(file);
  }

  return (
    <div className="team-banner-tab">
      <div className="team-banner-previews">
        <figure className="team-banner-preview" data-aspect="landscape">
          <TeamArtwork palette={draft.palette} motif={draft.bannerMotif} code={draft.shortCode} crop={draft.bannerCrop}
            imageUrl={hasCustom ? bannerUrl : undefined} label="16:9 桌面横幅预览" />
          <figcaption><Monitor size={13} aria-hidden="true" />16:9 桌面卡片</figcaption>
        </figure>
        <figure className="team-banner-preview" data-aspect="portrait">
          <TeamArtwork palette={draft.palette} motif={draft.bannerMotif} code={draft.shortCode} crop={draft.bannerCrop}
            aspect="portrait" imageUrl={hasCustom ? bannerUrl : undefined} label="9:16 手机横幅预览" />
          <figcaption><Smartphone size={13} aria-hidden="true" />9:16 手机列表</figcaption>
        </figure>
      </div>

      <p className="team-field-hint">
        {hasCustom
          ? draft.bannerFile ? '已选新横幅，点击「保存」后才上传。' : '正在使用已保存的自定义横幅。'
          : `未上传自定义横幅，当前显示预设纹样「${TEAM_MOTIF_LABELS[draft.bannerMotif]}」。`}
        一张原图同时保存 16:9 与 9:16 两种构图。
      </p>

      <div className="team-inline">
        <label htmlFor={inputId} className="team-upload-label" data-disabled={blocked ? 'true' : 'false'}>
          <ImagePlus size={14} aria-hidden="true" />{decoding ? '正在读取图片…' : hasCustom ? '更换横幅原图' : '选择横幅原图'}
        </label>
        <input id={inputId} className="team-visually-hidden" type="file" accept={TEAM_BANNER_ACCEPT} disabled={blocked} onChange={pick} />
        {hasCustom ? (
          <button type="button" className="team-text-btn" disabled={blocked || !bannerUrl} onClick={onRecrop}>
            <Crop size={13} aria-hidden="true" />重新裁切
          </button>
        ) : null}
        {hasCustom ? (
          <button type="button" className="team-text-btn" data-tone="danger" disabled={blocked} onClick={onReset}>
            <RotateCcw size={13} aria-hidden="true" />还原预设横幅
          </button>
        ) : null}
      </div>
      {error ? <p className="team-notice" data-tone="error" role="alert">{error}</p> : null}
    </div>
  );
}
