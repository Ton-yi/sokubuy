import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Image as ImageIcon, Trash2 } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { deleteHallMapBackground, loadHallMapBackgrounds, type CloudMapScope, type HallMapBackground } from '../lib/cloud-map-drafts.ts';
import { operationId } from '../lib/id.ts';
import './hall-map-background-library.css';

export default function HallMapBackgroundLibrary({ client, scope, hallId, revisionKey, disabled, onCreate, allowDelete = false, onBusyChange }: {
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
  const [removal, setRemoval] = useState<{ row: HallMapBackground; operationId: string }>();
  const [removing, setRemoving] = useState(false);
  const [removalError, setRemovalError] = useState('');
  const confirmation = useRef<HTMLDialogElement>(null);
  const removalRequest = useRef<AbortController>(null);

  useEffect(() => {
    setRows(undefined);
    setError('');
    if (!expanded) return;
    const request = new AbortController();
    void loadHallMapBackgrounds(client, scope, hallId, request.signal)
      .then(backgrounds => { if (!request.signal.aborted) setRows(backgrounds); })
      .catch(cause => { if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : '暂时无法读取底图库。'); });
    return () => request.abort();
  }, [client, scope, hallId, expanded, attempt, revisionKey]);

  useEffect(() => {
    if (!removal) return;
    const dialog = confirmation.current;
    dialog?.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, [removal]);
  useEffect(() => () => removalRequest.current?.abort(), []);

  async function removeBackground() {
    if (!removal || !allowDelete || disabled || removalRequest.current) return;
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

  return <section className="hall-map-background-library">
    <button className="hall-map-background-library-heading" type="button" aria-expanded={expanded} aria-controls={contentId}
      onClick={() => setExpanded(value => !value)}>
      <ImageIcon size={16} aria-hidden="true" />地图底图库<ChevronRight className="hall-map-background-library-chevron" size={16} aria-hidden="true" />
    </button>
    <div id={contentId} hidden={!expanded}>
      {expanded && (error ? <p className="hall-map-background-library-message" role="alert">{error}{' '}
        <button className="map-management-link" type="button" onClick={() => setAttempt(value => value + 1)}>重试</button>
      </p> : !rows ? <p className="hall-map-background-library-message" role="status">正在读取底图…</p>
        : rows.length ? <ul className="hall-map-background-library-grid">
          {rows.map(row => {
            const details = <>
              <span className="hall-map-background-library-image">
                {row.previewUrl ? <img src={row.previewUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <ImageIcon size={22} aria-hidden="true" />}
              </span>
              <strong>{row.background.name}</strong><small>{row.background.width} × {row.background.height}</small>
            </>;
            return <li key={row.imageHash}>{onCreate ? <button type="button" className="hall-map-background-library-card" disabled={disabled}
              aria-label={`用${row.background.name}新建地图模板`} onClick={() => onCreate(row)}>{details}</button>
              : <div className="hall-map-background-library-card">{details}</div>}
              {allowDelete && <button className="map-management-icon map-management-danger hall-map-background-library-delete" type="button"
                disabled={disabled || removing} aria-label={`删除底图 ${row.background.name}`} title="删除底图" onClick={() => {
                  setRemovalError('');
                  setRemoval({ row, operationId: operationId() });
                }}><Trash2 size={14} aria-hidden="true" /></button>}
            </li>;
          })}
        </ul> : <p className="hall-map-background-library-message">此展厅暂无已保存的底图。</p>)}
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
        <button type="button" className="map-management-button map-management-danger is-danger" disabled={removing || disabled || !allowDelete}
          onClick={() => void removeBackground()}>{removing ? '删除中…' : '确认删除'}</button>
      </div>
    </dialog>}
  </section>;
}
