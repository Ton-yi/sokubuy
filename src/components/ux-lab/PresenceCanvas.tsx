import type { CSSProperties } from 'react';
import {
  PRESENCE_CLOSE_ZOOM_OPACITY,
  closeZoomBlend,
  groupPresenceByBooth,
  isCloseZoom,
  presenceFreshness,
  presenceMarkerSpec,
  presenceOverlapOffset,
  resolvePresenceOpacity,
  type PresenceMarkerSize,
  type PresenceOutlineTone,
} from '../../lib/field-teammate-presence.ts';
import {
  PRESENCE_LAB_CANVAS,
  PRESENCE_LAB_FOCUS_BOOTH,
  type PresenceLabBooth,
  type PresenceLabTeammate,
} from '../../lib/ux-lab-presence-fixtures.ts';
import { PresenceMarker } from './PresenceMarker.tsx';
import { formatPresenceAge } from './presence-format.ts';
import { useUxLabI18n } from './i18n.ts';

export interface PresenceLabSettings {
  zoom: number;
  decaySeconds: number;
  /** Floor opacity as a whole percentage (0–50). */
  minOpacityPct: number;
  elapsed: number;
  size: PresenceMarkerSize;
  outline: PresenceOutlineTone;
}

export interface PresenceCanvasProps {
  booths: readonly PresenceLabBooth[];
  teammates: readonly PresenceLabTeammate[];
  settings: PresenceLabSettings;
}

type ZoomState = 'overview' | 'blend' | 'close';

const pct = (value: number) => `${Math.round(value * 100)}%`;

function zoomState(zoom: number): ZoomState {
  if (isCloseZoom(zoom)) return 'close';
  return closeZoomBlend(zoom) > 0 ? 'blend' : 'overview';
}

/** Dense hall canvas with the finalized Scheme C markers and a small map HUD. */
export function PresenceCanvas({ booths, teammates, settings }: PresenceCanvasProps) {
  const { t } = useUxLabI18n();
  const boothById = new Map(booths.map(booth => [booth.id, booth]));
  const focus = boothById.get(PRESENCE_LAB_FOCUS_BOOTH) ?? booths[0];
  const focusX = focus ? focus.x + focus.width : PRESENCE_LAB_CANVAS.width / 2;
  const focusY = focus ? focus.y + focus.height / 2 : PRESENCE_LAB_CANVAS.height / 2;
  const spec = presenceMarkerSpec(settings.size);
  const minOpacity = settings.minOpacityPct / 100;
  const schemeName = t('presence.scheme.c.name');
  const schemeTitle = t('presence.scheme.c.title');
  const state = zoomState(settings.zoom);
  const capPct = Math.round(PRESENCE_CLOSE_ZOOM_OPACITY * 100);

  const layerStyle = {
    width: `${PRESENCE_LAB_CANVAS.width}px`,
    height: `${PRESENCE_LAB_CANVAS.height}px`,
    transform: `scale(var(--pc-zoom)) translate(${-focusX}px, ${-focusY}px)`,
    '--pc-zoom': settings.zoom,
  } as CSSProperties;

  const opacities: number[] = [];
  const markers = [...groupPresenceByBooth(teammates).entries()].flatMap(([boothId, members]) => {
    const booth = boothById.get(boothId);
    if (!booth) return [];
    // Oldest first so the freshest report is painted on top of the stack.
    const ordered = [...members].sort((a, b) => b.baseSecondsAgo - a.baseSecondsAgo);
    return ordered.map((member, index) => {
      const age = settings.elapsed + member.baseSecondsAgo;
      const opacity = resolvePresenceOpacity({
        elapsedSeconds: age,
        decaySeconds: settings.decaySeconds,
        minOpacity,
        zoom: settings.zoom,
      });
      opacities.push(opacity);
      return (
        <PresenceMarker
          key={member.id}
          booth={booth}
          initial={member.initial}
          hue={member.hue}
          size={settings.size}
          outline={settings.outline}
          opacity={opacity}
          freshness={presenceFreshness(age, settings.decaySeconds)}
          offsetX={presenceOverlapOffset(index, ordered.length, spec.avatar).x}
          overlapCount={ordered.length}
          label={t('presence.marker.aria', { name: member.name, booth: booth.label, ago: formatPresenceAge(age, t) })}
        />
      );
    });
  });
  const fresh = opacities.length > 0 ? Math.max(...opacities) : 0;
  const stale = opacities.length > 0 ? Math.min(...opacities) : 0;

  return (
    <figure className="ux-pc" data-presence-scheme="c">
      <figcaption className="ux-pc-caption">
        <span className="ux-pc-badge">{schemeName}</span>
        <strong>{schemeTitle}</strong>
        <span className="ux-pc-desc">{t('presence.scheme.c.desc')}</span>
      </figcaption>
      <div
        className="ux-pc-viewport"
        role="group"
        aria-label={t('presence.canvas.aria', { hall: t('presence.hall.name'), scheme: `${schemeName} ${schemeTitle}` })}
      >
        <div className="ux-pc-layer" style={layerStyle}>
          {booths.map(booth => (
            <span
              key={booth.id}
              className="ux-pc-booth"
              aria-hidden="true"
              data-booth-state={booth.state}
              style={{ left: `${booth.x}px`, top: `${booth.y}px`, width: `${booth.width}px`, height: `${booth.height}px` }}
            >
              {booth.label}
            </span>
          ))}
          {markers}
        </div>
        {/* Map HUD: zoom state on the left, live opacity of the freshest / stalest marker on the right. */}
        <div className="ux-pc-hud">
          <span className="ux-pc-chip" data-zoom-state={state}>
            {state === 'close'
              ? t('presence.zoom.closeActive', { cap: capPct })
              : t(state === 'blend' ? 'presence.zoom.blendActive' : 'presence.zoom.overviewActive')}
          </span>
          <span className="ux-pc-chip ux-num">
            {t('presence.readout.fresh', { value: pct(fresh) })}
            {' · '}
            {t('presence.readout.stale', { value: pct(stale) })}
          </span>
        </div>
      </div>
    </figure>
  );
}
