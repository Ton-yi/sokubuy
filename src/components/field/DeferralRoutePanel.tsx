import { useId, useState } from 'react';
import { Check, Clock3, MapPin, Route, TriangleAlert, X } from 'lucide-react';
import type { AutoRouteAnchor, DeferralRouteOrderStrategy } from '../../domain/route-auto-planner.ts';
import { formatDeferralListDisplayName, useFieldV090Messages } from '../../i18n/field-v090-wave1.ts';
import type { EventDeferralListConfig } from '../../lib/event-preferences.ts';
import { fieldTokyoDateTime } from '../../lib/field-deferrals.ts';
import { Button } from '../../ui/Button.tsx';
import FieldNavDialog from '../FieldNavDialog.tsx';
import { useSmartRouteCopy } from '../field-route/smart-route-i18n.ts';
import { DeferralIconGlyph } from './DeferralListPills.tsx';
import './deferral-editor.css';

export type DeferralRouteMap = {
  mapId: string;
  name: string;
  /** Eligible booth count before the 500-stop cap. */
  count: number;
  /** An ISO timestamp, epoch milliseconds or a preformatted JST HH:mm. */
  earliestDueAt: string | number;
  lastMarkedBoothCode?: string | null;
  unlocatedCount?: number;
};

export type DeferralRouteStart = AutoRouteAnchor | 'last_marked';

export type DeferralRouteSelection = {
  mapId: string;
  strategy: DeferralRouteOrderStrategy;
  /** Resolve last_marked to the selected map's startNode before planning. */
  start: DeferralRouteStart;
};

export type DeferralRoutePanelProps = {
  list: EventDeferralListConfig;
  maps: readonly DeferralRouteMap[];
  initialMapId?: string;
  unmappedCount?: number;
  otherDayCount?: number;
  hiddenByFilterCount?: number;
  activeRouteName?: string | null;
  busy?: boolean;
  error?: string | null;
  onDismiss: () => void;
  onPreview: (selection: DeferralRouteSelection) => void | Promise<void>;
  onStartNow: (selection: DeferralRouteSelection) => void | Promise<void>;
};

const strategies = [
  { value: 'due_time', title: 'deferredRouteDue', hint: 'deferredRouteDueHint', Icon: Clock3 },
  { value: 'shortest_path', title: 'deferredRouteShortest', hint: 'deferredRouteShortestHint', Icon: Route },
] as const;

const anchors = [
  ['keep_first', 'anchorKeepFirst'],
  ['top_left', 'anchorTopLeft'],
  ['top_right', 'anchorTopRight'],
  ['bottom_left', 'anchorBottomLeft'],
  ['bottom_right', 'anchorBottomRight'],
] as const;

function firstTime(value: string | number) {
  if (typeof value === 'string' && /^\d{2}:\d{2}$/.test(value)) return value;
  return fieldTokyoDateTime(value).time || '—';
}

function RouteChoice({ group, value, checked, disabled, title, hint, icon, select }: {
  group: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  title: string;
  hint: string;
  icon: typeof MapPin;
  select: () => void;
}) {
  const Icon = icon;
  return (
    <label className="dl-route-choice">
      <input
        type="radio"
        name={group}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={select}
      />
      <Icon size={18} aria-hidden />
      <span>
        <strong>{title}</strong>
        <small>{hint}</small>
      </span>
      <span className="dl-radio-mark">
        {checked && <Check size={14} strokeWidth={3} aria-hidden />}
      </span>
    </label>
  );
}

function RouteNotes({ panel, map, otherMaps }: {
  panel: DeferralRoutePanelProps;
  map?: DeferralRouteMap;
  otherMaps: number;
}) {
  const { t } = useFieldV090Messages();
  const counts = [
    ['deferredRouteExcludedMap', panel.unmappedCount],
    ['deferredRouteExcludedDay', panel.otherDayCount],
    ['deferredRouteExcludedFilter', panel.hiddenByFilterCount],
    ['deferredRouteOtherMaps', otherMaps],
    ['deferredRouteUnlocated', map?.unlocatedCount],
    ['deferredRouteCapped', (map?.count ?? 0) - 500],
  ] as const;
  const notes = counts.flatMap(([key, count]) =>
    count && count > 0 ? [<li key={key}>{t(key, { count })}</li>] : []);
  if (!notes.length) return null;
  return <ul className="dl-route-notes">{notes}</ul>;
}

/** Mount once per open dialog so dismissing a preview resets the order to due time. */
export function DeferralRoutePanel(props: DeferralRoutePanelProps) {
  const {
    list,
    maps,
    initialMapId,
    activeRouteName,
    busy,
    error,
    onDismiss,
    onPreview,
    onStartNow,
  } = props;
  const { t, locale } = useFieldV090Messages();
  const { sr } = useSmartRouteCopy();
  const group = useId();
  const name = formatDeferralListDisplayName(list, locale);
  const available = maps.filter(item => item.count > 0);
  const [mapId, setMapId] = useState(initialMapId);
  const [strategy, setStrategy] = useState<DeferralRouteOrderStrategy>('due_time');
  const [startChoice, setStartChoice] = useState<DeferralRouteStart>();
  const [running, setRunning] = useState<'preview' | 'start' | null>(null);
  const [failure, setFailure] = useState('');
  const pending = !!busy || running !== null;
  const map = available.find(item => item.mapId === mapId) ?? available[0];
  const otherMaps = available.reduce((sum, item) => sum + (item === map ? 0 : item.count), 0);
  const last = map?.lastMarkedBoothCode;
  const start = startChoice && (startChoice !== 'last_marked' || last)
    ? startChoice
    : last ? 'last_marked' : 'top_left';

  function selectMap(id: string) {
    setMapId(id);
    setStartChoice(undefined);
    setFailure('');
  }

  async function submit(action: 'preview' | 'start') {
    if (pending || !map) return;
    setRunning(action);
    setFailure('');
    try {
      const callback = action === 'preview' ? onPreview : onStartNow;
      await callback({ mapId: map.mapId, strategy, start });
    } catch (cause) {
      setFailure(cause instanceof Error && cause.message ? cause.message : t('deferredRouteSaveFailed'));
    } finally {
      setRunning(null);
    }
  }

  return (
    <FieldNavDialog
      className="live-field-task-nav__picker dl-route-dialog"
      title={t('deferredRouteMakeAria', { name })}
      onDismiss={onDismiss}
    >
      <div data-ui-root="" data-ui-scene="expressive" className="dl-route" aria-busy={pending}>
        <div className="dl-route-head">
          <h2>{t('deferredRouteMake')}</h2>
          <span className="dl-pill" data-deferral-color={list.color}>
            <DeferralIconGlyph icon={list.icon} />
            <span className="dl-clip" title={name}>{name}</span>
          </span>
          <Button variant="ghost" size="icon" data-no-swipe="" aria-label={t('closeAction')} onClick={onDismiss}>
            <X size={19} aria-hidden />
          </Button>
        </div>
        <div className="dl-route-body">
          {available.length > 1 && (
            <div role="radiogroup" aria-label={t('deferredRouteMap')} className="dl-route-group">
              <h3>{t('deferredRouteMap')}</h3>
              {available.map(item => (
                <RouteChoice
                  key={item.mapId}
                  group={group + '-map'}
                  value={item.mapId}
                  checked={item === map}
                  disabled={pending}
                  title={item.name}
                  hint={t('deferredRouteMapMeta', { count: item.count, time: firstTime(item.earliestDueAt) })}
                  icon={MapPin}
                  select={() => selectMap(item.mapId)}
                />
              ))}
            </div>
          )}
          {!map && !pending && <p role="status">{t('deferredRouteEmpty')}</p>}
          <div role="radiogroup" aria-label={t('deferredRouteOrder')} className="dl-route-group">
            <h3>{t('deferredRouteOrder')}</h3>
            {strategies.map(({ value, title, hint, Icon }) => (
              <RouteChoice
                key={value}
                group={group + '-order'}
                value={value}
                checked={strategy === value}
                disabled={pending || !map}
                title={t(title)}
                hint={t(hint)}
                icon={Icon}
                select={() => setStrategy(value)}
              />
            ))}
          </div>
          <label className="dl-route-group">
            <strong>{t('deferredRouteStart')}</strong>
            <select
              className="dl-input"
              disabled={pending || !map}
              value={start}
              onChange={event => setStartChoice(event.currentTarget.value as DeferralRouteStart)}
            >
              {last && <option value="last_marked">{t('deferredRouteStartLast', { code: last })}</option>}
              {anchors.map(([value, label]) => <option key={value} value={value}>{sr(label)}</option>)}
            </select>
          </label>
          <RouteNotes panel={props} map={map} otherMaps={otherMaps} />
        </div>
        <div className="dl-route-foot" data-no-nav-swipe="">
          {activeRouteName && (
            <p className="dl-warning">
              <TriangleAlert size={16} aria-hidden />
              {t('deferredRouteEndsCurrent', { name: activeRouteName })}
            </p>
          )}
          {(error || failure) && <p role="alert">{error || failure}</p>}
          {busy && !running && <p role="status">{t('deferredRouteLoadingMap')}</p>}
          <div className="dl-actions">
            <Button
              size="lg"
              variant="secondary"
              loading={running === 'preview'}
              disabled={pending || !map}
              onClick={() => void submit('preview')}
            >
              {t('deferredRoutePreview')}
            </Button>
            <Button
              size="lg"
              variant="primary"
              loading={running === 'start'}
              disabled={pending || !map}
              onClick={() => void submit('start')}
            >
              {t('deferredRouteStartNow')}
            </Button>
          </div>
        </div>
      </div>
    </FieldNavDialog>
  );
}

export default DeferralRoutePanel;
