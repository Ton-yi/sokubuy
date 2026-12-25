import { useEffect, useRef, useState, type FormEvent } from 'react';
import Dexie, { type Table } from 'dexie';
import { operationId } from '../lib/id.ts';
import { getLocale } from '../i18n/index.ts';
import { getMapsTranslator, useMapsMessages } from '../i18n/maps.ts';
import './template-venue-picker.css';

type Venue = { id: string; name: string };
type Hall = Venue & { venue_id: string };
type Entry = Venue & { scope: string; venue_id: string | null };
export type LegacyTemplateDirectoryEntry = Venue & { venue_id: string | null };
export type TemplateLocation = { venueId: string; venueName: string; hallId: string; hallName: string };
type Props = {
  scope: string;
  value: TemplateLocation | null;
  onChange: (value: TemplateLocation | null) => void;
  disabled: boolean;
  venues?: readonly Venue[];
  halls?: readonly Hall[];
  allowLocalVenue: boolean;
  cloudCatalogue?: boolean;
  onCreateVenue?: (name: string) => Promise<Venue>;
  onCreateHall?: (venue: Venue, name: string) => Promise<Hall>;
};

const db = new Dexie('stallrun-venue-catalogue');
db.version(1).stores({ entries: '[scope+id],scope' });
const entries = db.table('entries') as Table<Entry, [string, string]>;
const normalizedName = (name: string) => name.trim().normalize('NFC');

/** Reads only the caller's account/team scope; migration and writes belong to its owner. */
export async function readLegacyTemplateDirectory(scope: string): Promise<LegacyTemplateDirectoryEntry[]> {
  const rows = await entries.where('scope').equals(scope).toArray();
  if (rows.some(row => row.scope !== scope || typeof row.id !== 'string' || !row.id.trim() ||
    typeof row.name !== 'string' || !row.name.trim() || (row.venue_id !== null && typeof row.venue_id !== 'string'))) {
    throw new Error(getMapsTranslator(getLocale())('venuePickerLegacyCorrupt'));
  }
  return rows.map(({ id, name, venue_id }) => ({ id, name, venue_id }));
}

async function saveEntry(scope: string, name: string, venue_id: string | null): Promise<Entry> {
  return db.transaction('rw', entries, async () => {
    const existing = await entries.where('scope').equals(scope).and(row => normalizedName(row.name) === normalizedName(name) && row.venue_id === venue_id).first();
    if (existing) return existing;
    const entry = { scope, id: operationId(), name, venue_id };
    await entries.add(entry);
    return entry;
  });
}

export default function TemplateVenuePicker({ scope, value, onChange, disabled, venues, halls, allowLocalVenue,
  cloudCatalogue = false, onCreateVenue, onCreateHall }: Props) {
  const { t } = useMapsMessages();
  const [local, setLocal] = useState<{ scope: string; rows: Entry[] } | null>(null);
  const [created, setCreated] = useState<{ scope: string; rows: Entry[] } | null>(null);
  const [venueId, setVenueId] = useState(value?.venueId ?? '');
  const [adding, setAdding] = useState<'venue' | 'hall' | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [localError, setLocalError] = useState('');
  const session = useRef<symbol | null>(null);
  const latest = useRef({ scope, cloudCatalogue, value, disabled });
  latest.current = { scope, cloudCatalogue, value, disabled };

  useEffect(() => {
    const current = Symbol();
    session.current = current;
    setLocal(null);
    setCreated(null);
    setVenueId('');
    autoPickedRef.current = false;
    setAdding(null);
    setName('');
    setBusy(false);
    setError('');
    setLocalError('');
    void readLegacyTemplateDirectory(scope).then(rows => {
      if (session.current === current) setLocal({ scope, rows: rows.map(row => ({ ...row, scope })) });
    }).catch(failure => {
      if (session.current === current) setLocalError(failure instanceof Error ? failure.message : t('venuePickerLocalReadError'));
    });
    return () => { session.current = null; };
  }, [scope, cloudCatalogue]);

  const localRows = local?.scope === scope ? local.rows : [];
  const createdRows = created?.scope === scope ? created.rows : [];
  const cloudVenueOptions = new Map((venues ?? []).map(venue => [venue.id, venue]));
  const cloudHallOptions = new Map((halls ?? []).map(hall => [hall.id, hall]));
  for (const row of createdRows) {
    if (row.venue_id === null) cloudVenueOptions.set(row.id, row);
    else cloudHallOptions.set(row.id, { id: row.id, name: row.name, venue_id: row.venue_id });
  }
  const venueOptions = new Map(cloudVenueOptions);
  const hallOptions = new Map(cloudHallOptions);
  if (!cloudCatalogue) {
    for (const row of localRows) {
      if (row.venue_id === null) venueOptions.set(row.id, row);
      else hallOptions.set(row.id, { id: row.id, name: row.name, venue_id: row.venue_id });
    }
  }
  // A saved draft keeps its location label even while the team directory is loading.
  if (value && !venueOptions.has(value.venueId)) venueOptions.set(value.venueId, { id: value.venueId, name: value.venueName });
  if (value && !hallOptions.has(value.hallId)) hallOptions.set(value.hallId, { id: value.hallId, name: value.hallName, venue_id: value.venueId });
  const venue = venueOptions.get(value?.venueId ?? venueId);
  const visibleHalls = [...hallOptions.values()].filter(hall => hall.venue_id === venue?.id);
  const soleVenue = venueOptions.size === 1 ? [...venueOptions.values()][0] : undefined;
  const soleVenueHalls = soleVenue ? [...hallOptions.values()].filter(hall => hall.venue_id === soleVenue.id) : [];
  const soleHall = soleVenueHalls.length === 1 ? soleVenueHalls[0] : undefined;
  const autoPickedRef = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    if (value || disabled || autoPickedRef.current) return;
    if (soleVenue && !venueId) {
      autoPickedRef.current = true;
      setVenueId(soleVenue.id);
    }
    if (soleVenue && soleHall) {
      autoPickedRef.current = true;
      onChangeRef.current({ venueId: soleVenue.id, venueName: soleVenue.name, hallId: soleHall.id, hallName: soleHall.name });
    }
  }, [value, disabled, soleVenue?.id, soleVenue?.name, soleHall?.id, soleHall?.name, venueId]);
  const blocked = disabled || busy;
  const localReady = local?.scope === scope;
  const canCreateVenue = Boolean(onCreateVenue) || (!cloudCatalogue && allowLocalVenue);
  const canCreateHall = Boolean(onCreateHall) || !cloudCatalogue;
  const venueCreationReady = onCreateVenue ? venues !== undefined : localReady;
  const hallCreationReady = onCreateHall ? halls !== undefined && Boolean(venue && cloudVenueOptions.has(venue.id)) : localReady;
  const isCloudSave = adding === 'venue' ? Boolean(onCreateVenue) : Boolean(onCreateHall);
  const savedLegacyLocation = cloudCatalogue && value && (!cloudVenueOptions.has(value.venueId) || !cloudHallOptions.has(value.hallId));

  function selectHall(id: string) {
    autoPickedRef.current = true;
    const hall = visibleHalls.find(row => row.id === id);
    if (!venue) return;
    setVenueId(venue.id);
    onChange(hall ? { venueId: venue.id, venueName: venue.name, hallId: hall.id, hallName: hall.name } : null);
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = normalizedName(name);
    if (blocked || !adding || !title || !session.current || (adding === 'hall' && !venue)) return;
    const kind = adding;
    const callback = kind === 'venue' ? onCreateVenue : onCreateHall;
    if ((!callback && (cloudCatalogue || !localReady)) || !(kind === 'venue' ? venueCreationReady : hallCreationReady)) return;
    const current = session.current;
    const original = value;
    const parent = kind === 'hall' ? venue! : null;
    const parentId = parent?.id ?? null;
    const options = callback
      ? parent ? [...cloudHallOptions.values()].filter(row => row.venue_id === parentId) : [...cloudVenueOptions.values()]
      : parent ? visibleHalls : [...venueOptions.values()];
    const duplicates = options.filter(row => normalizedName(row.name) === title);
    if (duplicates.length > 1) { setError(t('venuePickerDuplicateError')); return; }
    const duplicate = duplicates[0];
    setBusy(true);
    setError('');
    try {
      let chosen: Venue;
      if (duplicate) chosen = duplicate;
      else if (kind === 'venue' && onCreateVenue) chosen = await onCreateVenue(title);
      else if (kind === 'hall' && onCreateHall && parent) {
        const hall = await onCreateHall({ id: parent.id, name: parent.name }, title);
        if (hall.venue_id !== parent.id) throw new Error(t('venuePickerHallMismatch'));
        chosen = hall;
      } else chosen = await saveEntry(scope, title, parentId);
      if (session.current !== current || latest.current.scope !== scope || latest.current.cloudCatalogue !== cloudCatalogue) return;
      if (typeof chosen.id !== 'string' || !chosen.id.trim() || typeof chosen.name !== 'string' || !chosen.name.trim()) {
        throw new Error(t('venuePickerSaveUnverified'));
      }
      const saved: Entry = { id: chosen.id, name: chosen.name, venue_id: parentId, scope };
      if (!duplicate) {
        if (callback) setCreated(previous => ({ scope, rows: [...(previous?.scope === scope ? previous.rows : []).filter(row => row.id !== saved.id), saved] }));
        else setLocal(previous => ({ scope, rows: [...(previous?.scope === scope ? previous.rows : []).filter(row => row.id !== saved.id), saved] }));
      }
      setAdding(null);
      setName('');
      // Cloud creation runs through the parent's mutation, which disables the picker until React flushes
      // the reset; only a changed value (or a disabled local picker) should block auto-selecting the new entry.
      if ((!callback && latest.current.disabled) || latest.current.value !== original) return;
      if (parentId === null) {
        setVenueId(chosen.id);
        onChange(null);
      } else {
        onChange({ venueId: parentId, venueName: parent!.name, hallId: chosen.id, hallName: chosen.name });
      }
    } catch (failure) {
      if (session.current === current && latest.current.scope === scope && latest.current.cloudCatalogue === cloudCatalogue) {
        setError(failure instanceof Error ? failure.message : t('venuePickerSaveError'));
      }
    } finally {
      if (session.current === current && latest.current.scope === scope && latest.current.cloudCatalogue === cloudCatalogue) setBusy(false);
    }
  }

  function openForm(kind: 'venue' | 'hall') {
    setAdding(kind);
    setName('');
    setError('');
  }

  return <div className="template-venue-picker environment-workspace-picker" aria-label={t('venuePickerGroupAria')} aria-busy={busy}>
    <div className="template-venue-row">
      <label>{t('selectorVenue')}<select value={venue?.id ?? ''} disabled={blocked} onChange={event => {
        autoPickedRef.current = true;
        setVenueId(event.currentTarget.value); setAdding(null); setError(''); onChange(null);
      }}><option value="">{t('venuePickerSelectVenue')}</option>{[...venueOptions.values()].map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      {canCreateVenue && <button type="button" className="secondary" disabled={blocked || !venueCreationReady} onClick={() => openForm('venue')}>{onCreateVenue ? t('venuePickerAddVenue') : t('venuePickerAddLocalVenue')}</button>}
    </div>
    {venue && <div className="template-venue-row">
      <label>{t('selectorHall')}<select value={value?.hallId ?? ''} disabled={blocked} onChange={event => {
        setAdding(null); setError(''); selectHall(event.currentTarget.value);
      }}><option value="">{t('venuePickerSelectHall')}</option>{visibleHalls.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      {canCreateHall && <button type="button" className="secondary" disabled={blocked || !hallCreationReady} onClick={() => openForm('hall')}>{t('venuePickerAddHall')}</button>}
    </div>}
    {adding && <form className="template-venue-form" onSubmit={event => void create(event)}>
      <label>{adding === 'venue' ? t('venuePickerNewVenueName') : t('venuePickerNewHallName')}<input autoFocus required maxLength={80} value={name} disabled={blocked} onChange={event => setName(event.currentTarget.value)} /></label>
      <div className="environment-form-actions">
        <button className="primary" type="submit" disabled={blocked || !name.trim() || !(adding === 'venue' ? venueCreationReady : hallCreationReady)}>{busy ? t('bgLibSaving') : isCloudSave ? t('venuePickerSaveToTeam') : t('venuePickerSaveToBrowser')}</button>
        <button className="text-button" type="button" disabled={busy} onClick={() => { setAdding(null); setName(''); setError(''); }}>{t('bgLibCancel')}</button>
      </div>
    </form>}
    {cloudCatalogue && localRows.length > 0 && <p className="template-venue-note">{t('venuePickerLegacyNote')}</p>}
    {savedLegacyLocation && <p className="template-venue-note">{t('venuePickerSavedLegacyLocation')}</p>}
    {cloudCatalogue && localError && <p className="template-venue-note">{t('venuePickerLegacyReadError')}</p>}
    {(error || (!cloudCatalogue && localError)) && <p className="environment-error" role="alert">{error || localError}</p>}
  </div>;
}
