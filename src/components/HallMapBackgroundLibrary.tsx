import { useEffect, useId, useState } from 'react';
import { ChevronRight, Image as ImageIcon } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadHallMapBackgrounds, type CloudMapScope, type HallMapBackground } from '../lib/cloud-map-drafts.ts';
import './hall-map-background-library.css';

export default function HallMapBackgroundLibrary({ client, scope, hallId, revisionKey, disabled, onCreate }: {
  client: SupabaseClient;
  scope: CloudMapScope;
  hallId: string;
  revisionKey: string;
  disabled: boolean;
  onCreate?: (background: HallMapBackground) => void;
}) {
  const contentId = useId();
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [rows, setRows] = useState<HallMapBackground[]>();
  const [error, setError] = useState('');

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
              : <div className="hall-map-background-library-card">{details}</div>}</li>;
          })}
        </ul> : <p className="hall-map-background-library-message">此展厅暂无已保存的底图。</p>)}
    </div>
  </section>;
}
