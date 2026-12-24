import { AlertTriangle, RefreshCw, ShieldCheck } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import type { MapReplacementPreview } from '../../lib/event-maps.ts';
import type { MovedBoothReplacementDiff } from '../../lib/event-studio-preview.ts';
import { formatShortEventDay, type MultiDayConflict } from '../../lib/map-multiday.ts';
import { useEventStudioCopy } from '../activity-studio/event-studio-widgets-i18n.ts';
import './map-matrix-upgrade.css';

type Props = {
  checking?: boolean;
  preview?: MapReplacementPreview;
  multiDayConflicts?: readonly MultiDayConflict[];
  /** Booths that keep their identity but get a new code on the replacement map. */
  movedBooths?: readonly MovedBoothReplacementDiff[];
};

function BoothChips({ codes }: { codes: readonly string[] }) {
  return <ul className="map-replace-chips">
    {codes.map(code => <li key={code}><code>{code}</code></li>)}
  </ul>;
}

/** Sits beside the status card, so a long list is not read out as part of its alert. */
function MovedBooths({ booths }: { booths: readonly MovedBoothReplacementDiff[] }) {
  const { c } = useEventStudioCopy();
  return <section className="map-replace-moved" aria-label={c('movedTitle')}>
    <div className="map-replace-moved-head">
      <strong>{c('movedTitle')}</strong>
      <span className="map-matrix-count">{booths.length}</span>
    </div>
    <ul>
      {booths.map(booth => <li key={booth.boothId}>
        <code>{booth.oldCode}</code>
        <span className="map-replace-arrow">→</span>
        <code data-new="">{booth.newCode}</code>
        {booth.affectedTasks > 0 && <span className="map-replace-moved-tasks">{c('movedTasks', { n: booth.affectedTasks })}</span>}
      </li>)}
    </ul>
  </section>;
}

export default function MapReplacementStatusCard({ checking, preview, multiDayConflicts, movedBooths }: Props) {
  const { t } = useMapsMessages();
  const blocked = Boolean(multiDayConflicts?.length || preview?.blocked.length);
  const moved = !checking && movedBooths && movedBooths.length > 0 ? <MovedBooths booths={movedBooths} /> : null;
  const counts = preview ? { matched: preview.matched_count, total: preview.booth_count } : null;
  const liveMessage = checking ? t('dlgCheckingReplacement')
    : !blocked && counts ? `${t('dlgVersionGuard')} ${t('dlgReplacementClear', counts)}` : '';

  return <>
    <span className="esu-sr" role="status">{liveMessage}</span>
    {checking && <div className="map-replace-card" data-state="checking">
      <RefreshCw size={16} aria-hidden="true" />
      {t('dlgCheckingReplacement')}
    </div>}
    {!checking && blocked && <div className="map-replace-card" data-state="blocked" role="alert">
      <div className="map-replace-head">
        <span className="map-replace-icon"><AlertTriangle size={18} aria-hidden="true" /></span>
        <strong>{multiDayConflicts?.length
          ? t('dlgMultiDayConflictIntro', { count: multiDayConflicts.length })
          : preview && t('dlgReplacementBlocked', { count: preview.blocked.length })}</strong>
      </div>
      {multiDayConflicts?.length
        ? multiDayConflicts.map(conflict => <div key={conflict.day} className="map-replace-day">
          <strong>{t('selectorDayNumbered', { dayNumber: conflict.dayNumber, day: formatShortEventDay(conflict.day) })}</strong>
          <BoothChips codes={conflict.blocked} />
        </div>)
        : preview && <BoothChips codes={preview.blocked} />}
    </div>}
    {!checking && !blocked && counts && <div className="map-replace-card" data-state="clear">
      <span className="map-replace-icon"><ShieldCheck size={20} aria-hidden="true" /></span>
      <div className="map-replace-body">
        <strong>{t('dlgVersionGuard')}</strong>
        <span>{t('dlgReplacementClear', counts)}</span>
        <small>{t('dlgRematchById')}</small>
      </div>
    </div>}
    {moved}
  </>;
}
