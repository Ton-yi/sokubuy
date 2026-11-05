import { useEffect, useRef, useState, type FormEvent } from 'react';
import Dexie, { type Table } from 'dexie';
import { operationId } from '../lib/id.ts';
import './template-venue-picker.css';

type Venue = { id: string; name: string };
type Hall = Venue & { venue_id: string };
type Entry = Venue & { scope: string; venue_id: string | null };
export type TemplateLocation = { venueId: string; venueName: string; hallId: string; hallName: string };
type Props = {
  scope: string;
  value: TemplateLocation | null;
  onChange: (value: TemplateLocation | null) => void;
  disabled: boolean;
  venues?: readonly Venue[];
  halls?: readonly Hall[];
  allowLocalVenue: boolean;
};

const db = new Dexie('stallrun-venue-catalogue');
db.version(1).stores({ entries: '[scope+id],scope' });
const entries = db.table('entries') as Table<Entry, [string, string]>;

async function saveEntry(scope: string, name: string, venue_id: string | null): Promise<Entry> {
  return db.transaction('rw', entries, async () => {
    const existing = await entries.where('scope').equals(scope).and(row => row.name === name && row.venue_id === venue_id).first();
    if (existing) return existing;
    const entry = { scope, id: operationId(), name, venue_id };
    await entries.add(entry);
    return entry;
  });
}

export default function TemplateVenuePicker({ scope, value, onChange, disabled, venues = [], halls = [], allowLocalVenue }: Props) {
  const [local, setLocal] = useState<{ scope: string; rows: Entry[] } | null>(null);
  const [venueId, setVenueId] = useState(value?.venueId ?? '');
  const [adding, setAdding] = useState<'venue' | 'hall' | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const session = useRef<symbol | null>(null);
  const latest = useRef({ value, disabled });
  latest.current = { value, disabled };

  useEffect(() => {
    const current = Symbol();
    session.current = current;
    setVenueId('');
    setAdding(null);
    setName('');
    setBusy(false);
    setError('');
    void entries.where('scope').equals(scope).toArray().then(rows => {
      if (session.current === current) setLocal({ scope, rows });
    }).catch(() => {
      if (session.current === current) setError('本地会场资料暂时无法读取。');
    });
    return () => { session.current = null; };
  }, [scope]);

  const localRows = local?.scope === scope ? local.rows : [];
  const venueOptions = new Map(venues.map(venue => [venue.id, venue]));
  const hallOptions = new Map(halls.map(hall => [hall.id, hall]));
  for (const row of localRows) {
    if (row.venue_id === null) venueOptions.set(row.id, row);
    else hallOptions.set(row.id, { id: row.id, name: row.name, venue_id: row.venue_id });
  }
  // A saved draft keeps its location label even while the venue directory is loading.
  if (value && !venueOptions.has(value.venueId)) venueOptions.set(value.venueId, { id: value.venueId, name: value.venueName });
  if (value && !hallOptions.has(value.hallId)) hallOptions.set(value.hallId, { id: value.hallId, name: value.hallName, venue_id: value.venueId });
  const venue = venueOptions.get(value?.venueId ?? venueId);
  const visibleHalls = [...hallOptions.values()].filter(hall => hall.venue_id === venue?.id);
  const blocked = disabled || busy;

  function selectHall(id: string) {
    const hall = visibleHalls.find(row => row.id === id);
    if (!venue) return;
    setVenueId(venue.id);
    onChange(hall ? { venueId: venue.id, venueName: venue.name, hallId: hall.id, hallName: hall.name } : null);
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = name.trim();
    if (blocked || local?.scope !== scope || !adding || !title || (adding === 'hall' && !venue)) return;
    const current = session.current;
    const original = value;
    const parentId = adding === 'hall' ? venue!.id : null;
    const duplicate = parentId === null
      ? [...venueOptions.values()].find(row => row.name === title)
      : visibleHalls.find(row => row.name === title);
    setBusy(true);
    setError('');
    try {
      const chosen = duplicate ?? await saveEntry(scope, title, parentId);
      if (session.current !== current) return;
      if (!duplicate) setLocal({ scope, rows: [...local.rows.filter(row => row.id !== chosen.id), { ...chosen, scope, venue_id: parentId }] });
      setAdding(null);
      setName('');
      if (latest.current.disabled || latest.current.value !== original) return;
      if (parentId === null) {
        setVenueId(chosen.id);
        onChange(null);
      } else {
        onChange({ venueId: parentId, venueName: venue!.name, hallId: chosen.id, hallName: chosen.name });
      }
    } catch {
      if (session.current === current) setError('会场资料暂时无法保存，请重试。');
    } finally {
      if (session.current === current) setBusy(false);
    }
  }

  function openForm(kind: 'venue' | 'hall') {
    setAdding(kind);
    setName('');
    setError('');
  }

  return <div className="template-venue-picker environment-workspace-picker" aria-label="模板会场与展厅">
    <div className="template-venue-row">
      <label>会场<select value={venue?.id ?? ''} disabled={blocked} onChange={event => {
        setVenueId(event.currentTarget.value); setAdding(null); onChange(null);
      }}><option value="">选择会场</option>{[...venueOptions.values()].map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      {allowLocalVenue && <button type="button" className="secondary" disabled={blocked || local?.scope !== scope} onClick={() => openForm('venue')}>添加本机会场</button>}
    </div>
    {venue && <div className="template-venue-row">
      <label>展厅<select value={value?.hallId ?? ''} disabled={blocked} onChange={event => {
        setAdding(null); selectHall(event.currentTarget.value);
      }}><option value="">选择展厅</option>{visibleHalls.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      <button type="button" className="secondary" disabled={blocked || local?.scope !== scope} onClick={() => openForm('hall')}>添加展厅</button>
    </div>}
    {adding && <form className="template-venue-form" onSubmit={event => void create(event)}>
      <label>{adding === 'venue' ? '新会场名称' : '新展厅名称'}<input autoFocus required maxLength={80} value={name} disabled={blocked} onChange={event => setName(event.currentTarget.value)} /></label>
      <div className="environment-form-actions">
        <button className="primary" type="submit" disabled={blocked || !name.trim()}>保存到此浏览器</button>
        <button className="text-button" type="button" disabled={busy} onClick={() => setAdding(null)}>取消</button>
      </div>
    </form>}
    {error && <p className="environment-error" role="alert">{error}</p>}
  </div>;
}
