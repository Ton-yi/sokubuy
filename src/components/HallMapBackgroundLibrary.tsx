import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Download, Image as ImageIcon, LoaderCircle, Pencil, Plus, Trash2 } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { deleteHallMapBackground, loadHallMapBackgrounds, renameHallMapBackground, type CloudMapScope, type HallMapBackground } from '../lib/cloud-map-drafts.ts';
import { downloadHallMapBackground } from '../lib/hall-map-background-download.ts';
import { operationId } from '../lib/id.ts';
import './hall-map-background-library.css';

export default function HallMapBackgroundLibrary({ client, scope, hallId, revisionKey, disabled, onCreate, allowDelete: canManageCatalogue = false, onBusyChange }: {
  client: SupabaseClient;
  scope: CloudMapScope;
  hallId: string;
  revisionKey: string;
  disabled: boolean;
  onCreate?: (background: HallMapBackground) => void;
  allowDelete?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const contentId = useId();
  const confirmTitle = useId();
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [rows, setRows] = useState<HallMapBackground[]>();
  const [error, setError] = useState('');
  const [downloadingHash, setDownloadingHash] = useState<string>();
  const [downloadError, setDownloadError] = useState('');
  const [removal, setRemoval] = useState<{ row: HallMapBackground; operationId: string }>();
  const [removing, setRemoving] = useState(false);
  const [removalError, setRemovalError] = useState('');
  const [rename, setRename] = useState<{ imageHash: string; name: string; operationId: string }>();
  const [renameError, setRenameError] = useState('');
  const [renaming, setRenaming] = useState(false);
  const renameRequest = useRef<AbortController | null>(null);
  const confirmation = useRef<HTMLDialogElement>(null);
  const removalRequest = useRef<AbortController>(null);
  const downloadRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    setError('');
    if (!expanded) return;
    const request = new AbortController();
    void loadHallMapBackgrounds(client, scope, hallId, request.signal)
      .then(backgrounds => { if (!request.signal.aborted) setRows(backgrounds); })
      .catch(cause => { if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : '暂时无法读取底图库。'); });
    return () => request.abort();
  }, [client, scope, hallId, expanded, attempt, revisionKey]);

  useEffect(() => {
    downloadRequest.current?.abort();
    downloadRequest.current = null;
    setDownloadingHash(undefined);
    setDownloadError('');
    return () => {
      downloadRequest.current?.abort();
      downloadRequest.current = null;
    };
  }, [client, scope, hallId, expanded]);

  useEffect(() => {
    if (!removal) return;
    const dialog = confirmation.current;
    dialog?.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, [removal]);
  useEffect(() => () => removalRequest.current?.abort(), []);

  useEffect(() => {
    setRows(undefined);
    setRename(undefined);
    setRenameError('');
    setRenaming(false);
    return () => renameRequest.current?.abort();
  }, [client, scope, hallId, expanded]);

  async function saveName() {
    if (!rename || !canManageCatalogue || disabled || renameRequest.current) return;
    const request = new AbortController();
    renameRequest.current = request;
    setRenaming(true);
    setRenameError('');
    onBusyChange?.(true);
    try {
      const name = await renameHallMapBackground(client, scope, { hallId, ...rename }, request.signal);
      if (request.signal.aborted) return;
      setRows(current => current?.map(row => row.imageHash === rename.imageHash
        ? { ...row, background: { ...row.background, name } } : row));
      setRename(undefined);
      setAttempt(value => value + 1);
    } catch (cause) {
      if (!request.signal.aborted) setRenameError(cause instanceof Error ? cause.message : '底图重命名尚未确认，可重试。');
    } finally {
      renameRequest.current = null;
      if (!request.signal.aborted) setRenaming(false);
      onBusyChange?.(false);
    }
  }

  async function downloadBackground(row: HallMapBackground) {
    if (disabled || removing || downloadRequest.current) return;
    const request = new AbortController();
    downloadRequest.current = request;
    setDownloadingHash(row.imageHash);
    setDownloadError('');
    try {
      await downloadHallMapBackground(client, scope, row, { signal: request.signal });
    } catch (cause) {
      if (!request.signal.aborted) {
        setDownloadError(cause instanceof Error && cause.message ? cause.message : '底图原图暂时无法下载，请重试。');
      }
    } finally {
      if (downloadRequest.current === request) downloadRequest.current = null;
      if (!request.signal.aborted) setDownloadingHash(undefined);
    }
  }

  async function removeBackground() {
    if (!removal || !canManageCatalogue || disabled || removalRequest.current) return;
    const request = new AbortController();
    removalRequest.current = request;
    setRemoving(true);
    setRemovalError('');
    onBusyChange?.(true);
    try {
      await deleteHallMapBackground(client, scope, { hallId, imageHash: removal.row.imageHash, operationId: removal.operationId }, request.signal);
      if (request.signal.aborted) return;
      setRows(current => current?.filter(row => row.imageHash !== removal.row.imageHash));
      setAttempt(value => value + 1);
      setRemoval(undefined);
    } catch (cause) {
      if (!request.signal.aborted) setRemovalError(cause instanceof Error ? cause.message : '底图删除尚未确认，可重试。');
    } finally {
      removalRequest.current = null;
      if (!request.signal.aborted) setRemoving(false);
      onBusyChange?.(false);
    }
  }

  const downloadingRow = downloadingHash ? rows?.find(row => row.imageHash === downloadingHash) : undefined;

  return <section className="hall-map-background-library">
    <button className="hall-map-background-library-heading" type="button" aria-expanded={expanded} aria-controls={contentId}
      disabled={renaming} onClick={() => setExpanded(value => !value)}>
      <ImageIcon size={16} aria-hidden="true" /><span className="hall-map-background-library-title">地图底图库
        {onCreate && <small>点击底图即可用它新建模板</small>}</span>
      {rows && <span className="hall-map-background-library-count" aria-label={`共 ${rows.length} 张底图`}>{rows.length}</span>}
      {downloadingHash && <span className="hall-map-background-library-status" aria-hidden="true">正在下载原图…</span>}
      <ChevronRight className="hall-map-background-library-chevron" size={16} aria-hidden="true" />
    </button>
    <div id={contentId} hidden={!expanded}>
      {expanded && (error ? <p className="hall-map-background-library-message" role="alert">{error}{' '}
        <button className="map-management-link" type="button" onClick={() => setAttempt(value => value + 1)}>重试</button>
      </p> : !rows ? <p className="hall-map-background-library-message" role="status">正在读取底图…</p>
        : rows.length ? <>
          {downloadError && <p className="map-management-error hall-map-background-library-alert" role="alert">{downloadError}</p>}
          <p className="hall-map-background-library-sr" role="status" aria-live="polite">
            {downloadingRow ? `正在下载原图 ${downloadingRow.background.name}…` : downloadingHash ? '正在下载原图…' : ''}
          </p>
          <ul className="hall-map-background-library-grid">
            {rows.map(row => {
              const isDownloading = downloadingHash === row.imageHash;
              const editingName = canManageCatalogue && rename?.imageHash === row.imageHash;
              const details = <>
                <span className="hall-map-background-library-image">
                  {row.previewUrl ? <img src={row.previewUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <ImageIcon size={22} aria-hidden="true" />}
                  {onCreate && !editingName && <span className="hall-map-background-library-create-hint" aria-hidden="true"><Plus size={13} />新建模板</span>}
                </span>
                <strong>{row.background.name}</strong><small>{row.background.width} × {row.background.height}</small>
              </>;
              return <li key={row.imageHash}>{onCreate && !editingName ? <button type="button" className="hall-map-background-library-card" disabled={disabled}
                aria-label={`用${row.background.name}新建地图模板`} onClick={() => onCreate(row)}>{details}</button>
                : <div className="hall-map-background-library-card">{details}</div>}
                {editingName && rename && <form className="hall-map-background-library-rename"
                  onSubmit={event => { event.preventDefault(); void saveName(); }}>
                  <input autoFocus aria-label="底图名称" value={rename.name} disabled={renaming}
                    onChange={event => {
                      setRename({ imageHash: row.imageHash, name: event.target.value, operationId: operationId() });
                      setRenameError('');
                    }}
                    onKeyDown={event => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setRename(undefined); }
                    }} />
                  {renameError && <span role="alert" className="map-management-error">{renameError}</span>}
                  <small className="hall-map-background-library-rename-hint" aria-hidden="true">Enter 保存 · Esc 取消</small>
                  <div><button type="submit" className="map-management-button is-primary" disabled={disabled || renaming}>{renaming ? '保存中…' : '保存'}</button>
                    <button type="button" className="map-management-button" disabled={renaming} onClick={() => setRename(undefined)}>取消</button></div>
                </form>}
                {!editingName && <div className="hall-map-background-library-actions">
                  <button className="map-management-icon hall-map-background-library-action hall-map-background-library-download" type="button"
                    disabled={disabled || removing || Boolean(downloadingHash)} aria-busy={isDownloading || undefined}
                    data-downloading={isDownloading ? 'true' : undefined}
                    aria-label={isDownloading ? `正在下载原图 ${row.background.name}` : `下载底图 ${row.background.name}`}
                    title={isDownloading ? '正在下载原图…' : '下载原图'}
                    onClick={() => void downloadBackground(row)}>
                    {isDownloading ? <LoaderCircle size={14} className="hall-map-background-library-spinner" aria-hidden="true" />
                      : <Download size={14} aria-hidden="true" />}
                  </button>
                  {canManageCatalogue && <button type="button" className="map-management-icon hall-map-background-library-action"
                    disabled={disabled || removing || isDownloading} aria-label={`重命名底图 ${row.background.name}`} title="重命名"
                    onClick={() => {
                      setRenameError('');
                      setRename({ imageHash: row.imageHash, name: row.background.name, operationId: operationId() });
                    }}><Pencil size={14} aria-hidden="true" /></button>}
                  {canManageCatalogue && <button className="map-management-icon map-management-danger hall-map-background-library-action hall-map-background-library-delete" type="button"
                    disabled={disabled || removing || isDownloading} aria-label={`删除底图 ${row.background.name}`} title="删除底图" onClick={() => {
                      setRemovalError('');
                      setRemoval({ row, operationId: operationId() });
                    }}><Trash2 size={14} aria-hidden="true" /></button>}
                </div>}
              </li>;
            })}
          </ul>
        </> : <p className="hall-map-background-library-message">此展厅暂无已保存的底图。</p>)}
    </div>
    {removal && <dialog ref={confirmation} className="map-management-dialog hall-map-background-library-confirmation"
      aria-labelledby={confirmTitle} onCancel={event => { event.preventDefault(); if (!removing) setRemoval(undefined); }}>
      <h3 id={confirmTitle}>删除底图</h3>
      <div className="map-management-confirmation">
        <p>从此展厅的底图库移除「{removal.row.background.name}」。已经使用这张底图的模板和活动地图仍可继续使用。</p>
        {removalError && <p role="alert" className="map-management-error">{removalError}</p>}
      </div>
      <div className="map-management-dialog-actions">
        <button type="button" className="map-management-button" disabled={removing} onClick={() => setRemoval(undefined)}>取消</button>
        <button type="button" className="map-management-button map-management-danger is-danger" disabled={removing || disabled || !canManageCatalogue}
          onClick={() => void removeBackground()}>{removing ? '删除中…' : '确认删除'}</button>
      </div>
    </dialog>}
  </section>;
}
