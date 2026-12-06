import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Building2, ChevronDown, Plus, X } from 'lucide-react';
import type { ActivityLocationsInput } from '../lib/activity-locations.ts';
import { validEventDates } from '../lib/event-calendar.ts';
import { operationId } from '../lib/id.ts';
import { loadMapCatalog, type MapCatalog } from '../lib/map-management.ts';
import './activity-location-fields.css';

type Props = {
  client?: SupabaseClient;
  userId?: string;
  teamId?: string;
  dates: readonly string[];
  value: ActivityLocationsInput;
  onChange: (value: ActivityLocationsInput) => void;
  onCatalogLoaded?: (catalog: MapCatalog) => void;
  disabled?: boolean;
};
type CatalogueRead = {
  client: SupabaseClient;
  scope: string;
  result: MapCatalog | { error: string };
};

function HallCheckbox({ name, selected, total, onChange }: {
  name: string;
  selected: number;
  total: number;
  onChange: (selected: boolean) => void;
}) {
  const checked = total > 0 && selected === total;
  const partial = selected > 0 && selected < total;
  return <label className="activity-location-checkbox">
    <input type="checkbox" checked={checked} disabled={!total}
      ref={input => { if (input) input.indeterminate = partial; }}
      aria-checked={partial ? 'mixed' : checked} onChange={event => onChange(event.currentTarget.checked)} />
    <span>{name}</span>
    {partial && <small>{selected}/{total} 天</small>}
  </label>;
}

export default function ActivityLocationFields({ client, userId, teamId, dates, value, onChange, onCatalogLoaded, disabled }: Props) {
  const [read, setRead] = useState<CatalogueRead>();
  const [reload, setReload] = useState(0);
  const [selectedDay, setSelectedDay] = useState('');
  const catalogCallbackRef = useRef(onCatalogLoaded);
  catalogCallbackRef.current = onCatalogLoaded;
  const scope = `${userId ?? ''}:${teamId ?? ''}`;
  useEffect(() => {
    if (!client || !userId || !teamId) return;
    const controller = new AbortController();
    void loadMapCatalog(client, { userId, teamId, localScope: `activity-create:${teamId}` }, controller.signal).then(result => {
      if (!controller.signal.aborted) {
        setRead({ client, scope, result });
        catalogCallbackRef.current?.(result);
      }
    }).catch(cause => {
      if (!controller.signal.aborted) setRead({ client, scope,
        result: { error: cause instanceof Error ? cause.message : '暂时无法读取团队会场目录。' } });
    });
    return () => controller.abort();
  }, [client, reload, scope, teamId, userId]);

  const currentRead = read?.client === client && read?.scope === scope ? read?.result : undefined;
  const catalogue = currentRead && 'venues' in currentRead ? currentRead : undefined;
  const readError = currentRead && 'error' in currentRead ? currentRead.error : undefined;
  const validDays = [...new Set(dates.filter(day => validEventDates([day])))];
  const activeDay = validDays.includes(selectedDay) ? selectedDay : '';
  const editingDays = activeDay ? [activeDay] : validDays;
  const assigned = new Map(value.dayHalls.map(({ day, hallIds }) => [day, hallIds]));
  const selectedHallIds = new Set(editingDays.flatMap(day => assigned.get(day) ?? []));
  const checkedCount = (hallId: string) => editingDays.filter(day => assigned.get(day)?.includes(hallId)).length;
  const usedOnAnyDay = (hallId: string) => validDays.some(day => assigned.get(day)?.includes(hallId));

  function selectHall(hallId: string, selected: boolean, days = editingDays): ActivityLocationsInput['dayHalls'] {
    const next = new Map(assigned);
    for (const day of days) {
      const hallIds = next.get(day) ?? [];
      next.set(day, selected ? [...new Set([...hallIds, hallId])] : hallIds.filter(id => id !== hallId));
    }
    return Array.from(next, ([day, hallIds]) => ({ day, hallIds }));
  }

  function addVenue() {
    const venueId = operationId(), hallId = operationId();
    onChange({ dayHalls: selectHall(hallId, true, validDays), newVenues: [...value.newVenues, { id: venueId, name: '' }],
      newHalls: [...value.newHalls, { id: hallId, venueId, name: '' }] });
  }

  function addHall(venueId: string) {
    const hallId = operationId();
    onChange({ ...value, dayHalls: selectHall(hallId, true, validDays), newHalls: [...value.newHalls, { id: hallId, venueId, name: '' }] });
  }

  function removeHalls(hallIds: readonly string[], venueId?: string) {
    const removed = new Set(hallIds);
    onChange({ dayHalls: value.dayHalls.map(row => ({ ...row, hallIds: row.hallIds.filter(id => !removed.has(id)) })),
      newVenues: value.newVenues.filter(venue => venue.id !== venueId),
      newHalls: value.newHalls.filter(hall => !removed.has(hall.id)) });
  }

  function hallCheckbox(hallId: string, name: string) {
    return <HallCheckbox name={name} selected={checkedCount(hallId)} total={editingDays.length}
      onChange={selected => onChange({ ...value, dayHalls: selectHall(hallId, selected) })} />;
  }

  function newHallFields(halls: ActivityLocationsInput['newHalls']) {
    return halls.map(hall => <div className="activity-location-hall-draft" key={hall.id}>
      <label>展厅名称<input required={usedOnAnyDay(hall.id)} maxLength={120} value={hall.name} placeholder="例如，東１ホール" onChange={event => {
        const name = event.currentTarget.value;
        onChange({ ...value, newHalls: value.newHalls.map(item => item.id === hall.id ? { ...item, name } : item) });
      }} /></label>
      <button type="button" className="text-button activity-location-remove" aria-label={`移除展厅 ${hall.name || '未命名'}`}
        onClick={() => removeHalls([hall.id])}><X size={17} aria-hidden /></button>
      {hallCheckbox(hall.id, '用于所选日期')}
    </div>);
  }

  return <fieldset className="activity-location-fields" disabled={disabled}>
    <legend>会场与展厅</legend>
    <div className="activity-location-toolbar">
      {validDays.length > 1 ? <label>编辑日期<select value={activeDay} onChange={event => setSelectedDay(event.currentTarget.value)}>
        <option value="">全部日期</option>
        {validDays.map((day, index) => <option value={day} key={day}>第 {index + 1} 天 · {day}</option>)}
      </select></label> : <span>{validDays[0] ?? '请填写举办日期后选择展厅。'}</span>}
      <span>{selectedHallIds.size} 个展厅已选</span>
    </div>
    {validDays.length > 1 && !activeDay && <p className="activity-location-hint">在全部日期下勾选会应用到每一天。切换日期可分别调整。</p>}
    {teamId && (!currentRead ? <p className="activity-location-hint" role="status">正在读取团队会场与展厅…</p>
      : readError ? <div className="activity-location-read-error"><p role="alert">{readError}</p>
        <button type="button" className="text-button" onClick={() => { setRead(undefined); setReload(value => value + 1); }}>重新读取</button></div>
        : catalogue?.venues.length === 0 && <p className="activity-location-hint">团队还没有会场。</p>)}
    {catalogue?.venues.map(venue => {
      const existingHalls = catalogue.halls.filter(hall => hall.venue_id === venue.id);
      const draftHalls = value.newHalls.filter(hall => hall.venueId === venue.id);
      const halls = [...existingHalls, ...draftHalls];
      return <details className="activity-location-venue" key={venue.id} open={catalogue.venues.length === 1 || draftHalls.length > 0 || undefined}>
        <summary><Building2 size={16} aria-hidden /><strong>{venue.name}</strong>
          <small>{halls.filter(hall => selectedHallIds.has(hall.id)).length}/{halls.length} 个展厅</small><ChevronDown size={16} aria-hidden /></summary>
        <div className="activity-location-venue-body">
          {existingHalls.length > 0 && <ul className="activity-location-hall-list">{existingHalls.map(hall =>
            <li key={hall.id}>{hallCheckbox(hall.id, hall.name)}</li>)}</ul>}
          {newHallFields(draftHalls)}
          <button type="button" className="text-button" aria-label={`在 ${venue.name} 新增展厅`}
            onClick={() => addHall(venue.id)}><Plus size={16} aria-hidden />新增展厅</button>
        </div>
      </details>;
    })}
    {value.newVenues.map(venue => {
      const halls = value.newHalls.filter(hall => hall.venueId === venue.id);
      const used = halls.some(hall => usedOnAnyDay(hall.id));
      return <div className="activity-location-venue activity-location-venue-draft" role="group" aria-label={venue.name || '新增会场'} key={venue.id}>
        <div className="activity-location-draft-heading">
          <label>会场名称<input required={used} maxLength={200} value={venue.name} placeholder="例如，東京ビッグサイト" onChange={event => {
            const name = event.currentTarget.value;
            onChange({ ...value, newVenues: value.newVenues.map(item => item.id === venue.id ? { ...item, name } : item) });
          }} /></label>
          <button type="button" className="text-button activity-location-remove" aria-label={`移除会场 ${venue.name || '未命名'}`}
            onClick={() => removeHalls(halls.map(hall => hall.id), venue.id)}><X size={17} aria-hidden /></button>
        </div>
        {newHallFields(halls)}
        {validDays.length > 0 && !used &&
          <p className="activity-location-hint">请为这个会场添加并选用至少一个展厅。</p>}
        <button type="button" className="text-button" aria-label={`在 ${venue.name || '新增会场'} 新增展厅`}
          onClick={() => addHall(venue.id)}><Plus size={16} aria-hidden />新增展厅</button>
      </div>;
    })}
    {value.newHalls.length > 0 && <p className="activity-location-hint">选用的新会场和展厅会随活动一起保存。</p>}
    <button type="button" className="secondary activity-location-add-venue" onClick={addVenue}><Plus size={16} aria-hidden />新增会场</button>
  </fieldset>;
}
