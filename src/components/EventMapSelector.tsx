import type { EventMapRow } from '../lib/event-maps.ts';
import { mapHallSortOrder, mapVenueSortOrder } from '../lib/field-event-menu.ts';
import './event-map-selector.css';

interface Props {
  maps: readonly EventMapRow[];
  selectedMapId: string;
  onChange: (mapId: string) => void;
  eventDays?: readonly string[];
  showDate?: boolean;
  disabled?: boolean;
}

type VenueGroup = { id: string; name: string; sortOrder: number; maps: EventMapRow[] };
const order = new Intl.Collator('zh-CN', { numeric: true });
const hallName = (map: EventMapRow) => map.hall?.name ?? map.name;
const finiteOrder = (value: number | null) => value ?? Number.POSITIVE_INFINITY;

function groupMaps(maps: readonly EventMapRow[]) {
  const venues = new Map<string, VenueGroup>();
  for (const map of maps) {
    const venue = map.hall?.venue;
    const id = venue?.id ?? '';
    const vo = finiteOrder(mapVenueSortOrder(map));
    let group = venues.get(id);
    if (!group) {
      group = { id, name: venue?.name ?? '会场暂不可读', sortOrder: vo, maps: [] };
      venues.set(id, group);
    } else {
      group.sortOrder = Math.min(group.sortOrder, vo);
    }
    group.maps.push(map);
  }
  for (const group of venues.values()) {
    group.maps.sort((a, b) => {
      const lho = finiteOrder(mapHallSortOrder(a));
      const rho = finiteOrder(mapHallSortOrder(b));
      if (lho !== rho) return lho - rho;
      return order.compare(hallName(a), hallName(b)) || a.id.localeCompare(b.id);
    });
  }
  return [...venues.values()].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return order.compare(a.name, b.name) || a.id.localeCompare(b.id);
  });
}

export default function EventMapSelector({ maps, selectedMapId, onChange, eventDays, showDate = true, disabled }: Props) {
  const selected = maps.find(map => map.id === selectedMapId);
  const selectedDay = selected?.event_day ?? '';
  const days = [...new Set(maps.map(map => map.event_day ?? ''))].sort();
  const venues = groupMaps(maps.filter(map => !selected || (map.event_day ?? '') === selectedDay));
  function dateLabel(day: string) {
    const index = eventDays?.indexOf(day) ?? -1;
    return index >= 0 ? `第${index + 1}天 · ${day}` : day || '未设置日期';
  }
  const venueName = (group: VenueGroup) => {
    const matches = venues.filter(option => option.name === group.name);
    return matches.length === 1 ? group.name : `${group.name}（${matches.indexOf(group) + 1}）`;
  };
  if (!selected) return <div className="event-map-selector">
    <label>切换到可用地图
      <select value="" disabled={disabled} onChange={event => onChange(event.currentTarget.value)}>
        <option value="" disabled>选择会场和展厅</option>
        {venues.map(group => <optgroup key={group.id} label={venueName(group)}>
          {group.maps.map(map => <option key={map.id} value={map.id}>{[map.event_day && dateLabel(map.event_day), hallName(map)].filter(Boolean).join(' · ')}</option>)}
        </optgroup>)}
      </select>
    </label>
  </div>;
  const venue = venues.find(group => group.id === (selected.hall?.venue?.id ?? ''));
  if (!venue) return null;

  return <div className="event-map-selector" role="group" aria-label="选择活动地图">
    {showDate && (days.length > 1 ? <label>活动日期
      <select value={selectedDay} disabled={disabled} onChange={event => {
        const next = maps.filter(map => (map.event_day ?? '') === event.currentTarget.value);
        const sameHall = next.find(map => map.hall?.id === selected.hall?.id);
        const sameVenue = next.find(map => map.hall?.venue?.id === selected.hall?.venue?.id);
        const map = sameHall ?? sameVenue ?? next[0];
        if (map) onChange(map.id);
      }}>
        {days.map(day => <option key={day} value={day}>{dateLabel(day)}</option>)}
      </select>
    </label> : selectedDay && <div><span>活动日期</span><strong>{dateLabel(selectedDay)}</strong></div>)}
    {venues.length > 1 ? <label>会场
      <select value={venue.id} title={venueName(venue)} disabled={disabled} onChange={event => {
        const next = venues.find(group => group.id === event.currentTarget.value);
        if (next) onChange(next.maps[0].id);
      }}>
        {venues.map(group => <option key={group.id} value={group.id}>{venueName(group)}</option>)}
      </select>
    </label> : <div><span>会场</span><strong>{venue.name}</strong></div>}
    {venue.maps.length > 1 ? <label>展厅
      <select value={selected.id} title={hallName(selected)} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}>
        {venue.maps.map(map => <option key={map.id} value={map.id}>{hallName(map)}</option>)}
      </select>
    </label> : <div><span>展厅</span><strong>{hallName(selected)}</strong></div>}
  </div>;
}
