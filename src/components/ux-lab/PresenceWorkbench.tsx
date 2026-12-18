import './ux-lab-presence.css';
import './ux-lab-presence-markers.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PRESENCE_DEFAULT_DECAY_SECONDS,
  PRESENCE_DEFAULT_MIN_OPACITY,
  PRESENCE_DEFAULT_OUTLINE,
  clampDecaySeconds,
  resolvePresenceOpacity,
} from '../../lib/field-teammate-presence.ts';
import {
  PRESENCE_LAB_ELAPSED_MAX,
  PRESENCE_LAB_TEAMMATES,
  PRESENCE_LAB_ZOOM_MAX,
  PRESENCE_LAB_ZOOM_MIN,
  PRESENCE_LAB_ZOOM_OVERVIEW,
  createPresenceLabBooths,
} from '../../lib/ux-lab-presence-fixtures.ts';
import { PresenceCanvas, type PresenceLabSettings } from './PresenceCanvas.tsx';
import { PresenceControls, type PresencePlaySpeed } from './PresenceControls.tsx';
import { PresenceMapListPanel } from './PresenceMapListPanel.tsx';
import { PRESENCE_SCHEMES, type PresenceScheme } from './PresenceMarker.tsx';
import { useUxLabI18n } from './i18n.ts';

type PresenceView = 'compare' | 'single';

const INITIAL_SETTINGS: PresenceLabSettings = {
  zoom: PRESENCE_LAB_ZOOM_OVERVIEW,
  decaySeconds: PRESENCE_DEFAULT_DECAY_SECONDS,
  minOpacityPct: Math.round(PRESENCE_DEFAULT_MIN_OPACITY * 100),
  elapsed: 0,
  size: 'standard',
  outline: PRESENCE_DEFAULT_OUTLINE,
};

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function sanitize(patch: Partial<PresenceLabSettings>): Partial<PresenceLabSettings> {
  const next = { ...patch };
  // Non-finite input (e.g. NaN from an emptied range) is dropped instead of clamped to NaN.
  if (next.zoom !== undefined) {
    if (Number.isFinite(next.zoom)) next.zoom = clamp(next.zoom, PRESENCE_LAB_ZOOM_MIN, PRESENCE_LAB_ZOOM_MAX);
    else delete next.zoom;
  }
  if (next.decaySeconds !== undefined) next.decaySeconds = clampDecaySeconds(next.decaySeconds);
  if (next.minOpacityPct !== undefined) {
    if (Number.isFinite(next.minOpacityPct)) next.minOpacityPct = clamp(Math.round(next.minOpacityPct), 0, 50);
    else delete next.minOpacityPct;
  }
  if (next.elapsed !== undefined) {
    if (Number.isFinite(next.elapsed)) next.elapsed = clamp(next.elapsed, 0, PRESENCE_LAB_ELAPSED_MAX);
    else delete next.elapsed;
  }
  return next;
}

export function PresenceWorkbench() {
  const { t } = useUxLabI18n();
  const booths = useMemo(createPresenceLabBooths, []);
  const [settings, setSettings] = useState<PresenceLabSettings>(INITIAL_SETTINGS);
  const [view, setView] = useState<PresenceView>('compare');
  const [scheme, setScheme] = useState<PresenceScheme>('a');
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<PresencePlaySpeed>(5);
  const elapsedRef = useRef(INITIAL_SETTINGS.elapsed);

  const updateSettings = useCallback((patch: Partial<PresenceLabSettings>) => {
    const clean = sanitize(patch);
    if (clean.elapsed !== undefined) elapsedRef.current = clean.elapsed;
    setSettings(previous => ({ ...previous, ...clean }));
  }, []);

  // Time playback: advance the scrubber with requestAnimationFrame, stop at the end.
  useEffect(() => {
    if (!playing || typeof window === 'undefined') return undefined;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      // rAF timestamps can precede `performance.now()` captured above; never step backwards.
      const delta = Math.max(0, Math.min(0.25, (now - last) / 1000));
      last = now;
      const next = Math.min(PRESENCE_LAB_ELAPSED_MAX, elapsedRef.current + delta * speed);
      elapsedRef.current = next;
      setSettings(previous => ({ ...previous, elapsed: next }));
      if (next >= PRESENCE_LAB_ELAPSED_MAX) {
        setPlaying(false);
        return;
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [playing, speed]);

  const togglePlay = () => {
    if (!playing && elapsedRef.current >= PRESENCE_LAB_ELAPSED_MAX) updateSettings({ elapsed: 0 });
    setPlaying(value => !value);
  };

  const restart = () => {
    setPlaying(false);
    updateSettings({ elapsed: 0 });
  };

  const readout = useMemo(() => {
    const values = PRESENCE_LAB_TEAMMATES.map(member => resolvePresenceOpacity({
      elapsedSeconds: settings.elapsed + member.baseSecondsAgo,
      decaySeconds: settings.decaySeconds,
      minOpacity: settings.minOpacityPct / 100,
      zoom: settings.zoom,
    }));
    return { fresh: Math.max(...values), stale: Math.min(...values) };
  }, [settings]);

  return (
    <section className="ux-pl" data-presence-lab="" aria-labelledby="ux-pl-heading">
      <header className="ux-pl-head">
        <div className="ux-pl-head-text">
          <h2 id="ux-pl-heading">{t('presence.heading')}</h2>
          <p>{t('presence.caption')}</p>
        </div>
        <div className="ux-seg ux-pl-view" role="group" aria-label={t('presence.view.label')}>
          {(['compare', 'single'] as const).map(mode => (
            <button key={mode} type="button" data-presence-view={mode} aria-pressed={view === mode} onClick={() => setView(mode)}>
              <span>{t(`presence.view.${mode}` as const)}</span>
            </button>
          ))}
        </div>
      </header>

      <div className="ux-pl-layout">
        <div className="ux-pl-stage">
          {view === 'compare' ? (
            <div className="ux-pl-compare">
              {PRESENCE_SCHEMES.map(item => (
                <PresenceCanvas
                  key={item} scheme={item} booths={booths} teammates={PRESENCE_LAB_TEAMMATES}
                  settings={settings} variant="compact"
                />
              ))}
            </div>
          ) : (
            <div className="ux-pl-single">
              <div className="ux-seg ux-pl-pick" role="group" aria-label={t('presence.scheme.pick')}>
                {PRESENCE_SCHEMES.map(item => (
                  <button key={item} type="button" data-presence-pick={item} aria-pressed={scheme === item} onClick={() => setScheme(item)}>
                    <span>{t(`presence.scheme.${item}.name` as const)}</span>
                  </button>
                ))}
              </div>
              <PresenceCanvas scheme={scheme} booths={booths} teammates={PRESENCE_LAB_TEAMMATES} settings={settings} variant="full" />
            </div>
          )}
          <ul className="ux-pl-legend" aria-hidden="true">
            <li><span className="ux-pl-legend-swatch" data-booth-legend="bought" />{t('presence.legend.bought')}</li>
            <li><span className="ux-pl-legend-swatch" data-booth-legend="todo" />{t('presence.legend.todo')}</li>
            <li><span className="ux-pl-legend-swatch" data-booth-legend="overlap" />{t('presence.legend.overlap')}</li>
          </ul>
        </div>

        <aside className="ux-pl-side">
          <PresenceControls
            settings={settings}
            onChange={updateSettings}
            playing={playing}
            onTogglePlay={togglePlay}
            onRestart={restart}
            speed={speed}
            onSpeedChange={setSpeed}
            readout={readout}
          />
          <PresenceMapListPanel elapsed={settings.elapsed} />
        </aside>
      </div>
    </section>
  );
}
