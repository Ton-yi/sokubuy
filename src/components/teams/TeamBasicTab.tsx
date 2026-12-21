import { lazy, Suspense, useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { Check, Crop, ImagePlus, Trash2 } from 'lucide-react';
import { buildCleanWorkspaceUrl, inspectSlugInput, SLUG_MAX_LENGTH } from '../../lib/clean-routes.ts';
import { classifyDrag, planImageIntake } from '../../lib/image-drop-routing.ts';
import type { TeamEditorDraft, TeamEditorMode } from '../../lib/team-editor-flow.ts';
import {
  TEAM_BANNER_MOTIFS, TEAM_ICON_INITIAL_MAX, TEAM_PALETTES, TEAM_SHORT_CODE_MAX, TEAM_SUMMARY_MAX,
} from '../../lib/team-profile.ts';
import ImageUpload from '../ImageUpload.tsx';
import {
  TEAM_MOTIF_LABELS, TEAM_PALETTE_LABELS, TeamArtwork, TeamAvatar, TeamCodeTag,
} from './TeamBrandVisuals.tsx';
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

  const previewLabel = intake.canRecrop ? '重新裁切团队头像' : hasIcon ? '更换团队头像' : '上传团队头像';
  return (
    <div className="team-field">
      <span className="team-field-label">1:1 团队头像</span>
      <div className="team-icon-row team-basic-avatar-row">
        <button type="button" className="team-basic-avatar-hit" data-dragging={dragging || undefined}
          aria-disabled={blocked || undefined} aria-label={previewLabel} title={`${previewLabel}（也可把图片拖到这里）`}
          onClick={() => { if (blocked) return; if (intake.canRecrop) intake.recrop(); else chooserRef.current?.click(); }}
          onDragOver={dragOver} onDragLeave={() => setDragging(false)} onDrop={drop}>
          <TeamAvatar name={previewName} palette={draft.palette} iconInitial={draft.iconInitial} imageUrl={iconUrl} size="lg" />
          <span className="team-basic-avatar-badge" aria-hidden="true">
            {intake.canRecrop ? <Crop size={12} /> : <ImagePlus size={12} />}
          </span>
        </button>
        <div className="team-basic-avatar-intake">
          <ImageUpload compact chooserRef={chooserRef} disabled={blocked} onFile={file => intake.pick(file)}
            dropLabel={intake.decoding ? '正在读取图片…' : hasIcon ? '拖入或点击更换头像' : '将头像拖到这里，或点击上传'} />
          {hasIcon ? (
            <div className="team-inline">
              {intake.canRecrop ? (
                <button type="button" className="team-text-btn" disabled={blocked} onClick={intake.recrop}>
                  <Crop size={13} aria-hidden="true" />重新裁切
                </button>
              ) : null}
              <button type="button" className="team-text-btn" data-tone="danger" disabled={blocked}
                onClick={() => { intake.forget(); onPatch({ iconFile: null, iconPath: null }); }}>
                <Trash2 size={13} aria-hidden="true" />移除头像
              </button>
            </div>
          ) : null}
        </div>
      </div>
      {intake.error ? <p className="team-notice" data-tone="error" role="alert">{intake.error}</p> : null}
      <p className="team-field-hint">选图、拖入（上传框或头像预览）或粘贴后先裁切为 1:1，确认后才替换头像；点击头像预览可重新裁切。未上传时显示首字徽章，图片在保存时才压缩上传。</p>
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
  const ids = { name: useId(), display: useId(), slug: useId(), slugHint: useId(), code: useId(), initial: useId(), summary: useId() };
  const previewName = draft.name.trim() || '新团队';
  const slugInspection = inspectSlugInput(draft.slug);
  const slugInvalid = slugInspection.status !== 'empty' && slugInspection.status !== 'valid';
  const slugPreviewUrl = slugInspection.status === 'valid'
    ? buildCleanWorkspaceUrl({ teamKey: slugInspection.normalized })
    : '';

  return (
    <div className="team-editor-split">
      <div className="team-editor-fields">
        <div className="team-field">
          <label htmlFor={ids.name}>团队名称</label>
          <input id={ids.name} className="team-input" value={draft.name} maxLength={120} required autoComplete="off"
            disabled={disabled || identityLocked} placeholder="例如：松叶跑摊组" onChange={event => onPatch({ name: event.currentTarget.value })} />
        </div>
        {mode === 'create' ? (
          <div className="team-field">
            <label htmlFor={ids.display}>团队内显示名</label>
            <input id={ids.display} className="team-input" value={draft.displayName} maxLength={80} required autoComplete="nickname"
              disabled={disabled || identityLocked} placeholder="例如：你的昵称" onChange={event => onPatch({ displayName: event.currentTarget.value })} />
          </div>
        ) : null}
        <div className="team-field">
          <label htmlFor={ids.slug}>团队短路径（选填）<Counter value={draft.slug} max={SLUG_MAX_LENGTH} /></label>
          <input id={ids.slug} className="team-input" style={{ fontFamily: 'var(--ui-font-mono)' }}
            value={draft.slug} maxLength={SLUG_MAX_LENGTH} autoComplete="off" autoCapitalize="none" spellCheck={false}
            disabled={disabled} placeholder="例如：matsu-team" aria-invalid={slugInvalid || undefined} aria-describedby={ids.slugHint}
            onChange={event => onPatch({ slug: event.currentTarget.value.toLowerCase() })} />
          <p id={ids.slugHint} className="team-field-hint"
            style={slugInvalid ? { color: 'var(--ui-danger-fg)' } : slugPreviewUrl ? { color: 'var(--ui-ok-fg)' } : undefined}>
            {slugInspection.status === 'valid'
              ? `简洁网址预览：${slugPreviewUrl}`
              : slugInspection.status === 'reserved'
                ? `「${slugInspection.normalized}」为系统保留路径，请更换其他名称。`
                : slugInvalid
                  ? '需为 3–32 位小写字母、数字或连字符，且首尾不能为连字符。'
                  : '设置后可通过简洁网址访问团队及生成直达合言葉链接，如 https://s.bbeday.cc/matsu-team；留空则使用默认编号。'}
          </p>
        </div>
        <div className="team-field-row">
          <div className="team-field">
            <label htmlFor={ids.code}>短码 <Counter value={draft.shortCode} max={TEAM_SHORT_CODE_MAX} /></label>
            <input id={ids.code} className="team-input team-code-input" value={draft.shortCode} disabled={disabled} placeholder="MATSU"
              onChange={event => onPatch({ shortCode: clip(event.currentTarget.value.toUpperCase(), TEAM_SHORT_CODE_MAX) })} />
          </div>
          <div className="team-field">
            <label htmlFor={ids.initial}>首字缩写 <Counter value={draft.iconInitial} max={TEAM_ICON_INITIAL_MAX} /></label>
            <input id={ids.initial} className="team-input" value={draft.iconInitial} disabled={disabled} placeholder="松"
              onChange={event => onPatch({ iconInitial: clip(event.currentTarget.value, TEAM_ICON_INITIAL_MAX) })} />
          </div>
        </div>
        <div className="team-field">
          <label htmlFor={ids.summary}>一句话简介 <Counter value={draft.summary} max={TEAM_SUMMARY_MAX} /></label>
          <textarea id={ids.summary} className="team-input" rows={2} value={draft.summary} disabled={disabled}
            placeholder="例如：东京综合同人展主攻东馆与企业摊"
            onChange={event => onPatch({ summary: clip(event.currentTarget.value.replace(/\r?\n/g, ' '), TEAM_SUMMARY_MAX) })} />
        </div>

        <fieldset className="team-field team-fieldset">
          <legend>团队色调</legend>
          <div className="team-swatches">
            {TEAM_PALETTES.map(palette => (
              <button key={palette} type="button" className="team-palette-swatch" data-palette={palette}
                aria-pressed={draft.palette === palette} disabled={disabled} onClick={() => onPatch({ palette })}>
                <span className="team-swatch-dot" aria-hidden="true">{draft.palette === palette ? <Check size={12} /> : null}</span>
                <span>{TEAM_PALETTE_LABELS[palette]}</span>
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="team-field team-fieldset">
          <legend>预设横幅纹样</legend>
          <div className="team-motifs">
            {TEAM_BANNER_MOTIFS.map(motif => (
              <button key={motif} type="button" className="team-motif-option" aria-pressed={draft.bannerMotif === motif}
                disabled={disabled} onClick={() => onPatch({ bannerMotif: motif })}>
                <TeamArtwork palette={draft.palette} motif={motif} code={draft.shortCode} />
                <span>{TEAM_MOTIF_LABELS[motif]}</span>
              </button>
            ))}
          </div>
          <p className="team-field-hint">上传自定义横幅后，预设纹样仅在横幅图片读取失败或被移除时显示。</p>
        </fieldset>

        <AvatarField draft={draft} previewName={previewName} iconUrl={iconUrl} disabled={disabled} onPatch={onPatch}
          registerPasteHandler={registerPasteHandler} />

        {mode === 'create' && onPickBanner ? (
          <CreateBannerSection draft={draft} bannerUrl={bannerUrl} decoding={bannerDecoding} error={bannerError}
            disabled={disabled} onPickBanner={onPickBanner} onRecropBanner={onRecropBanner} onPatch={onPatch} />
        ) : null}
      </div>

      <aside className="team-editor-preview" aria-label="品牌卡片预览">
        <span className="team-field-label">即时预览</span>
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
            <p className="team-card-summary">{draft.summary.trim() || '一句话介绍你的团队'}</p>
          </div>
        </div>
      </aside>
    </div>
  );
}
