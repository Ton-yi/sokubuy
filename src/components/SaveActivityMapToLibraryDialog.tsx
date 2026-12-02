import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Image as ImageIcon, RefreshCw, X } from 'lucide-react';
import type { CloudMapDraft, MapBackgroundSourceRef } from '../lib/cloud-map-drafts.ts';
import {
  defaultSaveToLibraryName, sameHallTeamLibraryTemplates,
  TeamLibraryOverwriteConflictError, validateSaveToTeamLibraryRequest,
  type ActivityMapSaveSourceKind, type SaveActivityMapToLibrarySource, type SaveToTeamLibraryMode,
} from '../lib/map-library-decouple.ts';
import { operationId } from '../lib/id.ts';
import './save-activity-map-to-library.css';

export type SaveActivityMapToLibraryRequest = {
  sourceKind: ActivityMapSaveSourceKind;
  sourceId: string;
  sourceRevision?: number;
  expectedSourceVersionId?: string;
  mode: SaveToTeamLibraryMode;
  targetTemplateId?: string;
  expectedTargetRevision: number;
  targetName: string;
  operationId: string;
  sourceImage?: MapBackgroundSourceRef;
};

export type SaveActivityMapToLibraryDialogProps = {
  source: SaveActivityMapToLibrarySource;
  teamTemplates: readonly (CloudMapDraft & { localOnly?: true })[];
  disabled?: boolean;
  onSubmit: (
    request: SaveActivityMapToLibraryRequest,
    onProgress: (stage: 'bridging_image' | 'saving') => void,
  ) => Promise<CloudMapDraft>;
  onRefreshTemplates?: () => void | Promise<void>;
  onClose: () => void;
};

function countBooths(cells: readonly { split?: string }[]): number {
  return cells.reduce((sum, cell) => sum + (cell.split === 'double' ? 2 : 1), 0);
}

function sourceDisplayName(source: SaveActivityMapToLibrarySource): string {
  return source.kind === 'activity_draft' ? source.draft.file.name : source.map.name;
}

function sourceHasBackground(source: SaveActivityMapToLibrarySource): boolean {
  return source.kind === 'activity_draft'
    ? Boolean(source.draft.imageHash || source.draft.image)
    : Boolean(source.hasBackgroundImage);
}

function sourceImageRef(source: SaveActivityMapToLibrarySource): MapBackgroundSourceRef | undefined {
  if (source.kind === 'activity_draft') {
    const { imageHash, imagePath, image } = source.draft;
    if (imageHash || imagePath || image) {
      return { bucket: 'stallrun-map-drafts', path: imagePath, imageHash, blob: image?.blob };
    }
    return undefined;
  }
  if (source.hasBackgroundImage && source.backgroundPath) {
    return { bucket: source.backgroundBucket ?? 'stallrun-event-maps', path: source.backgroundPath };
  }
  return undefined;
}

function formatSavedAt(saved?: string): string {
  if (!saved) return '已保存';
  const time = Date.parse(saved);
  if (!Number.isFinite(time)) return '已保存';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(time);
}

export default function SaveActivityMapToLibraryDialog({
  source, teamTemplates, disabled, onSubmit, onRefreshTemplates, onClose,
}: SaveActivityMapToLibraryDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const sourceName = sourceDisplayName(source);
  const sameHallTemplates = useMemo(
    () => sameHallTeamLibraryTemplates(teamTemplates, source.hall.id),
    [teamTemplates, source.hall.id],
  );
  const hasOverwriteCandidates = sameHallTemplates.length > 0;

  const [mode, setMode] = useState<SaveToTeamLibraryMode>('create_new');
  const [createName, setCreateName] = useState(sourceName);
  const [selectedTargetId, setSelectedTargetId] = useState<string | undefined>(sameHallTemplates[0]?.id);
  const [useSourceName, setUseSourceName] = useState(false);
  const [overwriteName, setOverwriteName] = useState('');
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState<'bridging_image' | 'saving' | undefined>();
  const [error, setError] = useState<Error | undefined>();
  const [conflict, setConflict] = useState(false);

  const selectedTarget = useMemo(
    () => sameHallTemplates.find(template => template.id === selectedTargetId),
    [sameHallTemplates, selectedTargetId],
  );

  useEffect(() => {
    if (!sameHallTemplates.length) {
      if (selectedTargetId !== undefined) setSelectedTargetId(undefined);
      return;
    }
    if (!selectedTargetId || !sameHallTemplates.some(template => template.id === selectedTargetId)) {
      setSelectedTargetId(sameHallTemplates[0].id);
    }
  }, [sameHallTemplates, selectedTargetId]);

  useEffect(() => { setOverwriteConfirmed(false); }, [selectedTargetId, selectedTarget?.revision, mode]);

  useEffect(() => {
    setOverwriteName(defaultSaveToLibraryName(sourceName, 'overwrite_existing', selectedTarget?.file.name, useSourceName));
  }, [sourceName, selectedTarget?.file.name, useSourceName]);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, []);

  const hasBackground = sourceHasBackground(source);
  const locationText = [source.venueName, source.hall.name].filter(Boolean).join(' · ') || source.hall.name;
  const subtitle = [source.venueName, source.hall.name, source.dayLabel].filter(Boolean).join(' · ');
  const sourceBoothCount = source.kind === 'activity_draft' ? countBooths(source.draft.file.cells) : source.boothCount;

  const activeName = mode === 'create_new' ? createName : overwriteName;
  const validation = validateSaveToTeamLibraryRequest({
    mode,
    targetName: activeName,
    targetTemplate: mode === 'overwrite_existing' ? selectedTarget : undefined,
    sourceHallId: source.hall.id,
    overwriteConfirmed,
  });
  const canSubmit = validation.valid && !submitting && !disabled && (mode === 'create_new' || hasOverwriteCandidates);

  type IdempotencyEntry = { operationId: string; targetTemplateId?: string };
  const idempotencyRef = useRef<Map<string, IdempotencyEntry>>(new Map());

  async function handleSubmit() {
    if (!canSubmit) return;
    const trimmedName = activeName.trim();
    const expectedTargetRevision = mode === 'create_new' ? 0 : selectedTarget!.revision;
    const targetId = mode === 'overwrite_existing' ? selectedTarget!.id : undefined;
    const sourceVersionKey = source.kind === 'activity_draft'
      ? String(source.draft.revision)
      : (source.map.template_version_id ?? '');
    const key = `${source.kind}:${sourceVersionKey}:${mode}:${targetId ?? ''}:${expectedTargetRevision}:${trimmedName}`;
    let entry = idempotencyRef.current.get(key);
    if (!entry) {
      entry = { operationId: operationId(), targetTemplateId: mode === 'create_new' ? operationId() : undefined };
      idempotencyRef.current.set(key, entry);
    }
    const request: SaveActivityMapToLibraryRequest = {
      sourceKind: source.kind,
      sourceId: source.kind === 'activity_draft' ? source.draft.id : source.map.id,
      sourceRevision: source.kind === 'activity_draft' ? source.draft.revision : undefined,
      expectedSourceVersionId: source.kind === 'event_map' ? source.map.template_version_id : undefined,
      mode,
      targetTemplateId: mode === 'create_new' ? entry.targetTemplateId : targetId,
      expectedTargetRevision,
      targetName: trimmedName,
      operationId: entry.operationId,
      sourceImage: sourceImageRef(source),
    };
    setSubmitting(true);
    setProgress(undefined);
    setError(undefined);
    setConflict(false);
    try {
      await onSubmit(request, stage => setProgress(stage));
      onClose();
    }
    catch (cause) {
      const err = cause instanceof Error ? cause : new Error('回存失败，请重试。');
      setError(err);
      setConflict(err instanceof TeamLibraryOverwriteConflictError);
    }
    finally {
      setSubmitting(false);
      setProgress(undefined);
    }
  }

  async function handleRefreshTemplates() {
    if (!onRefreshTemplates) return;
    try { await onRefreshTemplates(); }
    catch { /* keep the existing error so user can retry */ }
  }

  const submitLabel = mode === 'create_new'
    ? (submitting ? '正在回存…' : '另存为团队模板')
    : (submitting ? '正在覆盖回存…' : '确认覆盖并回存');
  const primaryClass = `save-to-library-submit${mode === 'overwrite_existing' ? ' save-to-library-submit-warning' : ''}`;

  return <dialog ref={dialogRef} className="save-to-library-dialog" aria-labelledby={titleId}
    onCancel={event => {
      event.preventDefault();
      if (submitting || disabled) return;
      onClose();
    }}>
    <header className="save-to-library-header">
      <div className="save-to-library-heading">
        <h2 id={titleId}>回存至团队模板库</h2>
        {subtitle && <p className="save-to-library-subtitle">{subtitle}</p>}
      </div>
      <button type="button" className="save-to-library-close" aria-label="关闭弹窗"
        disabled={submitting || disabled} onClick={onClose}><X size={19} /></button>
    </header>

    <section className="save-to-library-source" aria-label="来源地图">
      <div className="save-to-library-source-head">
        <strong className="save-to-library-source-name">{sourceName}</strong>
        <span className="save-to-library-source-revision">
          {source.kind === 'activity_draft'
            ? `活动独立模板 · 修订 ${source.draft.revision}`
            : '现场生效地图'}
        </span>
      </div>
      <div className="save-to-library-source-meta">
        {locationText && <span>{locationText}</span>}
        {source.dayLabel && <span>{source.dayLabel}</span>}
        <span className="save-to-library-booth-count">
          {source.kind === 'activity_draft'
            ? `${sourceBoothCount ?? 0} 个摊位`
            : typeof sourceBoothCount === 'number' ? `${sourceBoothCount} 个摊位` : '现场地图快照'}
        </span>
      </div>
      <div className="save-to-library-background">
        {hasBackground
          ? <span className="save-to-library-pill save-to-library-pill-info">
              <ImageIcon size={13} aria-hidden="true" />
              含底图 · 底图将同步归档至该展厅底图库
            </span>
          : <span className="save-to-library-pill save-to-library-pill-muted">空白底图</span>}
      </div>
    </section>

    <section className="save-to-library-modes" role="radiogroup" aria-label="回存方式">
      <div className={`save-to-library-mode${mode === 'create_new' ? ' is-active' : ''}`}>
        <label className="save-to-library-mode-select">
          <input type="radio" name="save-to-library-mode" value="create_new"
            checked={mode === 'create_new'} disabled={submitting || disabled}
            onChange={() => setMode('create_new')} />
          <div className="save-to-library-mode-summary">
            <strong className="save-to-library-mode-title">另存为新的地图模板</strong>
            <span className="save-to-library-mode-subtitle">在团队「{locationText}」模板库新建独立模板（修订 1）</span>
          </div>
        </label>
        {mode === 'create_new' && <div className="save-to-library-mode-form">
          <label className="save-to-library-field">
            <span>新模板名称</span>
            <input type="text" required maxLength={200} value={createName} autoComplete="off"
              disabled={submitting || disabled}
              onChange={event => setCreateName(event.currentTarget.value)} />
          </label>
          <p className="save-to-library-mode-note">新建后与本活动地图相互独立，团队其他活动可直接复制套用。</p>
        </div>}
      </div>

      <div className={`save-to-library-mode${mode === 'overwrite_existing' ? ' is-active' : ''}${!hasOverwriteCandidates ? ' is-disabled' : ''}`}>
        <label className="save-to-library-mode-select">
          <input type="radio" name="save-to-library-mode" value="overwrite_existing"
            checked={mode === 'overwrite_existing'}
            disabled={submitting || disabled || !hasOverwriteCandidates}
            onChange={() => setMode('overwrite_existing')} />
          <div className="save-to-library-mode-summary">
            <strong className="save-to-library-mode-title">覆盖更新既有模板</strong>
            <span className="save-to-library-mode-subtitle">更新同展厅既有团队模板，原历史版本自动保留</span>
          </div>
        </label>
        {!hasOverwriteCandidates
          ? <p className="save-to-library-mode-empty">该展厅在团队模板库中暂无既有模板，请使用「另存为新的地图模板」。</p>
          : mode === 'overwrite_existing' && <div className="save-to-library-mode-form">
            <ul className="save-to-library-targets" role="radiogroup" aria-label="待覆盖的团队模板">
              {sameHallTemplates.map(template => <li key={template.id}>
                <label className={`save-to-library-target${template.id === selectedTargetId ? ' is-active' : ''}`}>
                  <input type="radio" name="save-to-library-target" value={template.id}
                    checked={template.id === selectedTargetId} disabled={submitting || disabled}
                    onChange={() => setSelectedTargetId(template.id)} />
                  <div className="save-to-library-target-body">
                    <div className="save-to-library-target-head">
                      <strong className="save-to-library-target-name">{template.file.name}</strong>
                      <span className="save-to-library-pill save-to-library-pill-muted">修订 {template.revision}</span>
                    </div>
                    <div className="save-to-library-target-meta">
                      <span className="save-to-library-booth-count">{countBooths(template.file.cells)} 个摊位</span>
                      <span>{formatSavedAt(template.savedAt)}</span>
                    </div>
                  </div>
                </label>
              </li>)}
            </ul>

            <label className="save-to-library-toggle">
              <input type="checkbox" checked={useSourceName} disabled={submitting || disabled}
                onChange={event => setUseSourceName(event.currentTarget.checked)} />
              <span>使用活动地图名称「{sourceName}」替换原模板名</span>
            </label>

            <label className="save-to-library-field">
              <span>保存后的模板名称</span>
              <input type="text" required maxLength={200} value={overwriteName} autoComplete="off"
                disabled={submitting || disabled}
                onChange={event => setOverwriteName(event.currentTarget.value)} />
            </label>

            {selectedTarget && <div className="save-to-library-warning">
              <AlertTriangle size={16} aria-hidden="true" />
              <div className="save-to-library-warning-body">
                <strong>将覆盖既有团队模板「{selectedTarget.file.name}」（修订 {selectedTarget.revision} → {selectedTarget.revision + 1}）</strong>
                <p>原历史版本仍保留在版本记录中，且不会影响其他已套用活动。</p>
                <label className="save-to-library-confirm">
                  <input type="checkbox" checked={overwriteConfirmed} disabled={submitting || disabled}
                    onChange={event => setOverwriteConfirmed(event.currentTarget.checked)} />
                  <span>确认覆盖团队模板「{selectedTarget.file.name}」</span>
                </label>
              </div>
            </div>}
          </div>}
      </div>
    </section>

    {submitting && progress && <p className="save-to-library-progress" role="status">
      {progress === 'bridging_image' ? '正在同步底图至团队展厅底图库…' : '正在回存至团队模板库…'}
    </p>}

    {error && <div className="save-to-library-error" role="alert">
      <p>{error.message}</p>
      {conflict && onRefreshTemplates && <button type="button" className="save-to-library-refresh"
        onClick={handleRefreshTemplates} disabled={submitting || disabled}>
        <RefreshCw size={14} aria-hidden="true" />刷新模板列表
      </button>}
    </div>}

    <footer className="save-to-library-footer">
      <button type="button" className="save-to-library-cancel"
        disabled={submitting || disabled} onClick={onClose}>取消</button>
      <button type="button" className={primaryClass}
        disabled={!canSubmit} onClick={handleSubmit}>{submitLabel}</button>
    </footer>
  </dialog>;
}
