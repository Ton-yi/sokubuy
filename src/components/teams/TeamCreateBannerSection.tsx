import { useState, type DragEvent } from 'react';
import { Check, ChevronDown, Crop, Monitor, Smartphone, Trash2 } from 'lucide-react';
import { classifyDrag, planImageIntake } from '../../lib/image-drop-routing.ts';
import type { TeamEditorDraft } from '../../lib/team-editor-flow.ts';
import ImageUpload from '../ImageUpload.tsx';
import { TeamArtwork } from './TeamBrandVisuals.tsx';

const ASPECTS = [
  { aspect: 'landscape', label: '16:9 桌面卡片', Icon: Monitor },
  { aspect: 'portrait', label: '9:16 手机列表', Icon: Smartphone },
] as const;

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
        <span>顺手设定团队横幅（可选）</span>
        {hasBanner ? <span className="team-basic-banner-badge"><Check size={11} aria-hidden="true" />已裁切</span> : null}
      </summary>
      <div className="team-basic-banner-body">
        <p className="team-field-hint">一张原图同时裁出 16:9 与 9:16 两种构图，团队建立后随即保存；也可以稍后在「双比例横幅」分页设定。</p>
        <ImageUpload compact disabled={blocked} onFile={file => { setNotice(''); onPickBanner(file); }}
          dropLabel={decoding ? '正在读取图片…' : hasBanner ? '拖入或点击更换横幅原图' : '将横幅原图拖到这里，或点击上传'} />
        {hasBanner ? <>
          <div className="team-basic-banner-previews">
            {ASPECTS.map(({ aspect, label, Icon }) => (
              <button key={aspect} type="button" className="team-basic-banner-preview" data-aspect={aspect}
                data-dragging={dragging === aspect || undefined} aria-disabled={!canRecrop || undefined}
                aria-label={`重新裁切${label}横幅`} title="点击重新裁切，或拖入新的横幅原图"
                onClick={() => { if (canRecrop) onRecropBanner?.(); }}
                onDragOver={event => dragOver(event, aspect)} onDragLeave={() => setDragging(null)} onDrop={drop}>
                <TeamArtwork palette={draft.palette} motif={draft.bannerMotif} code={draft.shortCode} crop={draft.bannerCrop}
                  aspect={aspect} imageUrl={bannerUrl} />
                <span className="team-basic-banner-caption"><Icon size={12} aria-hidden="true" />{label}</span>
              </button>
            ))}
          </div>
          <div className="team-inline">
            <button type="button" className="team-text-btn" disabled={!canRecrop} onClick={() => onRecropBanner?.()}>
              <Crop size={13} aria-hidden="true" />重新裁切
            </button>
            <button type="button" className="team-text-btn" data-tone="danger" disabled={blocked}
              onClick={() => { setNotice(''); onPatch({ bannerFile: null, bannerPath: null, bannerCrop: null }); }}>
              <Trash2 size={13} aria-hidden="true" />移除横幅
            </button>
          </div>
        </> : null}
        {message ? <p className="team-notice" data-tone="error" role="alert">{message}</p> : null}
      </div>
    </details>
  );
}
