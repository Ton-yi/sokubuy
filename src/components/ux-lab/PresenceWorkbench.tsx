import './ux-lab-presence.css';
import './ux-lab-presence-controls.css';
import './ux-lab-presence-markers.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PRESENCE_CLOSE_ZOOM_OPACITY,
  PRESENCE_DEFAULT_DECAY_SECONDS,
  PRESENCE_DEFAULT_MIN_OPACITY,
  PRESENCE_DEFAULT_OUTLINE,
  PRESENCE_INITIAL_OPACITY,
  PRESENCE_MIN_OPACITY_CEILING,
  PRESENCE_MIN_OPACITY_FLOOR,
  clampDecaySeconds,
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
import { PresenceControls } from './PresenceControls.tsx';
import { PresenceLiveStrip, type PresencePlaySpeed } from './PresenceLiveStrip.tsx';
import { PresenceMapListPanel } from './PresenceMapListPanel.tsx';
import { useUxLabI18n } from './i18n.ts';

const toPct = (value: number) => Math.round(value * 100);

const INITIAL_SETTINGS: PresenceLabSettings = {
  zoom: PRESENCE_LAB_ZOOM_OVERVIEW,
  decaySeconds: PRESENCE_DEFAULT_DECAY_SECONDS,
  minOpacityPct: toPct(PRESENCE_DEFAULT_MIN_OPACITY),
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
    if (Number.isFinite(next.minOpacityPct)) {
      next.minOpacityPct = clamp(
        Math.round(next.minOpacityPct), toPct(PRESENCE_MIN_OPACITY_FLOOR), toPct(PRESENCE_MIN_OPACITY_CEILING),
      );
    } else delete next.minOpacityPct;
  }
  if (next.elapsed !== undefined) {
    if (Number.isFinite(next.elapsed)) next.elapsed = clamp(next.elapsed, 0, PRESENCE_LAB_ELAPSED_MAX);
    else delete next.elapsed;
  }
  return next;
}

/**
 * #ux-lab?tab=presence — finalized on Scheme C. The live preview (map + simulation
 * strip) is one sticky card: pinned above the settings on phones, and pinned beside
 * them on desktop, so every stepper tap can be watched without scrolling back.
 */
export function PresenceWorkbench() {
  const { t } = useUxLabI18n();
  const booths = useMemo(createPresenceLabBooths, []);
  const [settings, setSettings] = useState<PresenceLabSettings>(INITIAL_SETTINGS);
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

  return (
    <section className="ux-pl" data-presence-lab="" aria-labelledby="ux-pl-heading">
      <header className="ux-pl-head">
        <div className="ux-pl-head-text">
          <h2 id="ux-pl-heading">{t('presence.heading')}</h2>
          <p>
            {t('presence.caption', {
              fresh: toPct(PRESENCE_INITIAL_OPACITY),
              decay: PRESENCE_DEFAULT_DECAY_SECONDS,
              floor: toPct(PRESENCE_DEFAULT_MIN_OPACITY),
              cap: toPct(PRESENCE_CLOSE_ZOOM_OPACITY),
            })}
          </p>
        </div>
        <ul className="ux-pl-legend" aria-hidden="true">
          <li><span className="ux-pl-legend-swatch" data-booth-legend="bought" />{t('presence.legend.bought')}</li>
          <li><span className="ux-pl-legend-swatch" data-booth-legend="todo" />{t('presence.legend.todo')}</li>
          <li><span className="ux-pl-legend-swatch" data-booth-legend="overlap" />{t('presence.legend.overlap')}</li>
        </ul>
      </header>

      <div className="ux-pl-layout">
        {/* Sticky card: no ancestor may clip overflow (or it stops following the page), and the card
            itself stays unclipped so its paper band above can mask scrolled content. */}
        <div className="ux-pl-preview" data-presence-sticky-preview="" role="region" aria-label={t('presence.preview.label')}>
          <PresenceCanvas booths={booths} teammates={PRESENCE_LAB_TEAMMATES} settings={settings} />
          <PresenceLiveStrip
            elapsed={settings.elapsed}
            zoom={settings.zoom}
            playing={playing}
            speed={speed}
            onTogglePlay={togglePlay}
            onRestart={restart}
            onSpeedChange={setSpeed}
            onElapsedChange={elapsed => updateSettings({ elapsed })}
            onZoomChange={zoom => updateSettings({ zoom })}
          />
        </div>

        <div className="ux-pl-side">
          <PresenceControls settings={settings} onChange={updateSettings} />
          <PresenceMapListPanel elapsed={settings.elapsed} />
        </div>
      </div>
    </section>
  );
}
