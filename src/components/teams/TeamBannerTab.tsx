import { useRef, useState, type DragEvent } from 'react';
import { Crop, ImagePlus, Monitor, RotateCcw, Smartphone } from 'lucide-react';
import { classifyDrag, planImageIntake } from '../../lib/image-drop-routing.ts';
import type { TeamEditorDraft } from '../../lib/team-editor-flow.ts';
import ImageUpload from '../ImageUpload.tsx';
import { TEAM_MOTIF_LABELS, TeamArtwork } from './TeamBrandVisuals.tsx';
import { useRegisteredPasteHandler, type PasteHandlerRegistrar } from './useTeamPasteRegistration.ts';
import './team-editor.css';

export const TEAM_BANNER_ACCEPT = 'image/jpeg,image/png,image/webp';

type PreviewKind = 'desktop' | 'mobile';
const PREVIEWS = [
  { kind: 'desktop', aspect: 'landscape', label: '16:9 桌面横幅预览', caption: '16:9 桌面卡片', Icon: Monitor },
  { kind: 'mobile', aspect: 'portrait', label: '9:16 手机横幅预览', caption: '9:16 手机列表', Icon: Smartphone },
] as const;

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

  const action = canRecrop ? '重新裁切横幅' : hasCustom ? '更换横幅原图' : '选择横幅原图';
  const shownError = error || localError;

  return (
    <div className="team-banner-tab">
      <div className="team-banner-previews">
        {PREVIEWS.map(preview => {
          const active = dropKind === preview.kind;
          return (
            <figure key={preview.kind} className="team-banner-preview" data-aspect={preview.aspect}>
              <button type="button" className="team-banner-hit" data-banner-preview={preview.kind}
                data-drop-active={active ? 'true' : undefined} aria-disabled={blocked || undefined}
                aria-label={`${action}（${preview.caption}），也可将图片拖到这里替换`}
                onClick={activate} onDragOver={event => dragOver(event, preview.kind)} onDragLeave={dragLeave} onDrop={drop}>
                <TeamArtwork palette={draft.palette} motif={draft.bannerMotif} code={draft.shortCode} crop={draft.bannerCrop}
                  aspect={preview.aspect} imageUrl={hasCustom ? bannerUrl : undefined} label={preview.label} />
                <span className="team-banner-hit-cue" aria-hidden="true">
                  {canRecrop ? <Crop size={12} /> : <ImagePlus size={12} />}
                  {active ? '松开即替换' : canRecrop ? '点击裁切' : '点击选图'}
                </span>
              </button>
              <figcaption><preview.Icon size={13} aria-hidden="true" />{preview.caption}</figcaption>
            </figure>
          );
        })}
      </div>

      <p className="team-field-hint">
        {hasCustom
          ? draft.bannerFile ? '已选新横幅，点击「保存」后才上传。' : '正在使用已保存的自定义横幅。'
          : `未上传自定义横幅，当前显示预设纹样「${TEAM_MOTIF_LABELS[draft.bannerMotif]}」。`}
        一张原图同时保存 16:9 与 9:16 两种构图；点击上方预览可{canRecrop ? '重新裁切' : '选择图片'}，或把图片拖到预览上直接替换。
      </p>

      <ImageUpload compact className="team-banner-upload" accept={TEAM_BANNER_ACCEPT} disabled={blocked} chooserRef={chooserRef}
        dropLabel={decoding ? '正在读取图片…' : hasCustom ? '将新横幅原图拖到这里，或点击更换' : '将横幅原图拖到这里，或点击上传'}
        onFile={file => { setLocalError(''); onPickFile(file); }} />

      {hasCustom ? (
        <div className="team-inline">
          <button type="button" className="team-text-btn" disabled={blocked || !bannerUrl} onClick={onRecrop}>
            <Crop size={13} aria-hidden="true" />重新裁切
          </button>
          <button type="button" className="team-text-btn" data-tone="danger" disabled={blocked} onClick={onReset}>
            <RotateCcw size={13} aria-hidden="true" />还原预设横幅
          </button>
        </div>
      ) : null}
      {shownError ? <p className="team-notice" data-tone="error" role="alert">{shownError}</p> : null}
    </div>
  );
}
