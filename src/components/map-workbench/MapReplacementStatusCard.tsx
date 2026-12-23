import { AlertTriangle, RefreshCw, ShieldCheck } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import type { MapReplacementPreview } from '../../lib/event-maps.ts';
import { formatShortEventDay, type MultiDayConflict } from '../../lib/map-multiday.ts';
import './map-matrix-upgrade.css';

type Props = {
  checking?: boolean;
  preview?: MapReplacementPreview;
  multiDayConflicts?: readonly MultiDayConflict[];
};

function BoothChips({ codes }: { codes: readonly string[] }) {
  return <ul className="map-replace-chips">
    {codes.map(code => <li key={code}><code>{code}</code></li>)}
  </ul>;
}

export default function MapReplacementStatusCard({ checking, preview, multiDayConflicts }: Props) {
  const { t } = useMapsMessages();
  if (checking) return <div className="map-replace-card" data-state="checking" role="status">
    <RefreshCw size={16} aria-hidden="true" />
    {t('dlgCheckingReplacement')}
  </div>;

  if (multiDayConflicts?.length || preview?.blocked.length) {
    return <div className="map-replace-card" data-state="blocked" role="alert">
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
    </div>;
  }

  if (!preview) return null;
  const counts = { matched: preview.matched_count, total: preview.booth_count };
  return <div className="map-replace-card" data-state="clear" role="status">
    <span className="map-replace-icon"><ShieldCheck size={20} aria-hidden="true" /></span>
    <div className="map-replace-body">
      <strong>{t('dlgVersionGuard')}</strong>
      <span>{t('dlgRematchById')}</span>
    </div>
    <span className="map-replace-ratio" title={t('dlgReplacementClear', counts)}>{t('dlgMatchedRatio', counts)}</span>
  </div>;
}
