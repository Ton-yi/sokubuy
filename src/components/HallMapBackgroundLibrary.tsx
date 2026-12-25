import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Download, Image as ImageIcon, LoaderCircle, Pencil, Plus, Trash2 } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { deleteHallMapBackground, loadHallMapBackgrounds, renameHallMapBackground, type CloudMapScope, type HallMapBackground } from '../lib/cloud-map-drafts.ts';
import { downloadHallMapBackground } from '../lib/hall-map-background-download.ts';
import { operationId } from '../lib/id.ts';
import { useMapsMessages } from '../i18n/maps.ts';
import './hall-map-background-library.css';

export default function HallMapBackgroundLibrary({ client, scope, hallId, revisionKey, disabled, onCreate, allowDelete: canManageCatalogue = false, defaultExpanded = false, onBusyChange }: {
  client: SupabaseClient;
  scope: CloudMapScope;
  hallId: string;
  revisionKey: string;
  disabled: boolean;
  onCreate?: (background: HallMapBackground) => void;
  allowDelete?: boolean;
  defaultExpanded?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useMapsMessages();
  const contentId = useId();
  const confirmTitle = useId();
  const [expanded, setExpanded] = useState(defaultExpanded);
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
      .catch(cause => { if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : t('bgLibLoadError')); });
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
      if (!request.signal.aborted) setRenameError(cause instanceof Error ? cause.message : t('bgLibRenameError'));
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
        setDownloadError(cause instanceof Error && cause.message ? cause.message : t('bgLibDownloadError'));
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
      if (!request.signal.aborted) setRemovalError(cause instanceof Error ? cause.message : t('bgLibDeleteError'));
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
      <ImageIcon size={16} aria-hidden="true" /><span className="hall-map-background-library-title">{t('bgLibTitle')}
        {onCreate && <small>{t('bgLibCreateHintSub')}</small>}</span>
      {rows && <span className="hall-map-background-library-count" aria-label={t('bgLibCountAria', { count: rows.length })}>{rows.length}</span>}
      {downloadingHash && <span className="hall-map-background-library-status" aria-hidden="true">{t('bgLibDownloading')}</span>}
      <ChevronRight className="hall-map-background-library-chevron" size={16} aria-hidden="true" />
    </button>
    <div id={contentId} hidden={!expanded}>
      {expanded && (error ? <p className="hall-map-background-library-message" role="alert">{error}{' '}
        <button className="map-management-link" type="button" onClick={() => setAttempt(value => value + 1)}>{t('bgLibRetry')}</button>
      </p> : !rows ? <p className="hall-map-background-library-message" role="status">{t('bgLibLoading')}</p>
        : rows.length ? <>
          {downloadError && <p className="map-management-error hall-map-background-library-alert" role="alert">{downloadError}</p>}
          <p className="hall-map-background-library-sr" role="status" aria-live="polite">
            {downloadingRow ? t('bgLibDownloadingNamed', { name: downloadingRow.background.name }) : downloadingHash ? t('bgLibDownloading') : ''}
          </p>
          <ul className="hall-map-background-library-grid">
            {rows.map(row => {
              const isDownloading = downloadingHash === row.imageHash;
              const editingName = canManageCatalogue && rename?.imageHash === row.imageHash;
              const details = <>
                <span className="hall-map-background-library-image">
                  {row.previewUrl ? <img src={row.previewUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <ImageIcon size={22} aria-hidden="true" />}
                  {onCreate && !editingName && <span className="hall-map-background-library-create-hint" aria-hidden="true"><Plus size={13} />{t('bgLibCreateHint')}</span>}
                </span>
                <strong>{row.background.name}</strong><small>{row.background.width} × {row.background.height}</small>
              </>;
              return <li key={row.imageHash}>{onCreate && !editingName ? <button type="button" className="hall-map-background-library-card" disabled={disabled}
                aria-label={t('bgLibCreateCardAria', { name: row.background.name })} onClick={() => onCreate(row)}>{details}</button>
                : <div className="hall-map-background-library-card">{details}</div>}
                {editingName && rename && <form className="hall-map-background-library-rename"
                  onSubmit={event => { event.preventDefault(); void saveName(); }}>
                  <input autoFocus aria-label={t('bgLibNameAria')} value={rename.name} disabled={renaming}
                    onChange={event => {
                      setRename({ imageHash: row.imageHash, name: event.target.value, operationId: operationId() });
                      setRenameError('');
                    }}
                    onKeyDown={event => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setRename(undefined); }
                    }} />
                  {renameError && <span role="alert" className="map-management-error">{renameError}</span>}
                  <small className="hall-map-background-library-rename-hint" aria-hidden="true">{t('bgLibRenameShortcutHint')}</small>
                  <div><button type="submit" className="map-management-button is-primary" disabled={disabled || renaming}>{renaming ? t('bgLibSaving') : t('bgLibSave')}</button>
                    <button type="button" className="map-management-button" disabled={renaming} onClick={() => setRename(undefined)}>{t('bgLibCancel')}</button></div>
                </form>}
                {!editingName && <div className="hall-map-background-library-actions">
                  <button className="map-management-icon hall-map-background-library-action hall-map-background-library-download" type="button"
                    disabled={disabled || removing || Boolean(downloadingHash)} aria-busy={isDownloading || undefined}
                    data-downloading={isDownloading ? 'true' : undefined}
                    aria-label={isDownloading ? t('bgLibDownloadingNamedAria', { name: row.background.name }) : t('bgLibDownloadNamedAria', { name: row.background.name })}
                    title={isDownloading ? t('bgLibDownloading') : t('bgLibDownloadTitle')}
                    onClick={() => void downloadBackground(row)}>
                    {isDownloading ? <LoaderCircle size={14} className="hall-map-background-library-spinner" aria-hidden="true" />
                      : <Download size={14} aria-hidden="true" />}
                  </button>
                  {canManageCatalogue && <button type="button" className="map-management-icon hall-map-background-library-action"
                    disabled={disabled || removing || isDownloading} aria-label={t('bgLibRenameNamedAria', { name: row.background.name })} title={t('bgLibRenameTitle')}
                    onClick={() => {
                      setRenameError('');
                      setRename({ imageHash: row.imageHash, name: row.background.name, operationId: operationId() });
                    }}><Pencil size={14} aria-hidden="true" /></button>}
                  {canManageCatalogue && <button className="map-management-icon map-management-danger hall-map-background-library-action hall-map-background-library-delete" type="button"
                    disabled={disabled || removing || isDownloading} aria-label={t('bgLibDeleteNamedAria', { name: row.background.name })} title={t('bgLibDeleteTitle')} onClick={() => {
                      setRemovalError('');
                      setRemoval({ row, operationId: operationId() });
                    }}><Trash2 size={14} aria-hidden="true" /></button>}
                </div>}
              </li>;
            })}
          </ul>
        </> : <p className="hall-map-background-library-message">{t('bgLibEmpty')}</p>)}
    </div>
    {removal && <dialog ref={confirmation} className="map-management-dialog hall-map-background-library-confirmation"
      aria-labelledby={confirmTitle} onCancel={event => { event.preventDefault(); if (!removing) setRemoval(undefined); }}>
      <h3 id={confirmTitle}>{t('bgLibDeleteTitle')}</h3>
      <div className="map-management-confirmation">
        <p>{t('bgLibDeleteConfirmBody', { name: removal.row.background.name })}</p>
        {removalError && <p role="alert" className="map-management-error">{removalError}</p>}
      </div>
      <div className="map-management-dialog-actions">
        <button type="button" className="map-management-button" disabled={removing} onClick={() => setRemoval(undefined)}>{t('bgLibCancel')}</button>
        <button type="button" className="map-management-button map-management-danger is-danger" disabled={removing || disabled || !canManageCatalogue}
          onClick={() => void removeBackground()}>{removing ? t('bgLibDeleting') : t('bgLibConfirmDelete')}</button>
      </div>
    </dialog>}
  </section>;
}
