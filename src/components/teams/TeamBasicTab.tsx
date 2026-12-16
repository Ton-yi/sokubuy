import { useId, type ChangeEvent } from 'react';
import { Check, ImagePlus, Trash2 } from 'lucide-react';
import type { TeamEditorDraft, TeamEditorMode } from '../../lib/team-editor-flow.ts';
import {
  TEAM_BANNER_MOTIFS, TEAM_ICON_INITIAL_MAX, TEAM_PALETTES, TEAM_SHORT_CODE_MAX, TEAM_SUMMARY_MAX,
} from '../../lib/team-profile.ts';
import {
  TEAM_MOTIF_LABELS, TEAM_PALETTE_LABELS, TeamArtwork, TeamAvatar, TeamCodeTag,
} from './TeamBrandVisuals.tsx';
import './team-editor.css';

const ICON_ACCEPT = 'image/jpeg,image/png,image/webp';
const clip = (value: string, max: number) => [...value].slice(0, max).join('');
const length = (value: string) => [...value].length;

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
}

function Counter({ value, max }: { value: string; max: number }) {
  return <span className="team-field-count ui-num" data-over={length(value) > max ? 'true' : 'false'}>{`${length(value)} / ${max}`}</span>;
}

export default function TeamBasicTab({ mode, draft, iconUrl, bannerUrl, disabled = false, identityLocked = false, onPatch }: TeamBasicTabProps) {
  const ids = { name: useId(), display: useId(), code: useId(), initial: useId(), summary: useId(), icon: useId() };
  const previewName = draft.name.trim() || '新团队';

  function pickIcon(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file && ICON_ACCEPT.split(',').includes(file.type)) onPatch({ iconFile: file });
  }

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

        <div className="team-field">
          <span className="team-field-label">1:1 团队头像</span>
          <div className="team-icon-row">
            <TeamAvatar name={previewName} palette={draft.palette} iconInitial={draft.iconInitial} imageUrl={iconUrl} size="lg" />
            <div className="team-inline">
              <label htmlFor={ids.icon} className="team-upload-label" data-disabled={disabled ? 'true' : 'false'}>
                <ImagePlus size={14} aria-hidden="true" />{draft.iconFile || draft.iconPath ? '更换头像' : '上传头像'}
              </label>
              <input id={ids.icon} className="team-visually-hidden" type="file" accept={ICON_ACCEPT} disabled={disabled} onChange={pickIcon} />
              {draft.iconFile || draft.iconPath ? (
                <button type="button" className="team-text-btn" data-tone="danger" disabled={disabled}
                  onClick={() => onPatch({ iconFile: null, iconPath: null })}>
                  <Trash2 size={13} aria-hidden="true" />移除头像
                </button>
              ) : null}
            </div>
          </div>
          <p className="team-field-hint">未上传时显示首字徽章。图片在保存时才压缩上传。</p>
        </div>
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
