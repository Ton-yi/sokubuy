import type { CSSProperties } from 'react';
import {
  groupPresenceByBooth,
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
import { PresenceMarker, type PresenceScheme } from './PresenceMarker.tsx';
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
  scheme: PresenceScheme;
  booths: readonly PresenceLabBooth[];
  teammates: readonly PresenceLabTeammate[];
  settings: PresenceLabSettings;
  variant: 'compact' | 'full';
}

/**
 * Same-booth fan-out per scheme (screen px). A / C spread sideways; B keeps every
 * pin tip inside its own booth's top edge; D keeps the freshest (front-most) head on
 * the booth shoulder and fans older heads diagonally behind it.
 */
function schemeOffset(scheme: PresenceScheme, index: number, count: number, avatar: number, boothWidth: number, zoom: number) {
  const base = presenceOverlapOffset(index, count, avatar);
  if (scheme === 'b') {
    const limit = Math.max(0, (boothWidth * zoom) / 2 - avatar * 0.15 - 1);
    return { x: Math.max(-limit, Math.min(limit, base.x)), y: 0 };
  }
  if (scheme === 'd') {
    // `ordered` is oldest-first, so the last index is the freshest and sits at (0, 0).
    const step = avatar * 0.42;
    const dist = Math.max(0, count - 1 - index);
    return { x: dist * step, y: -dist * step };
  }
  return base;
}

export function PresenceCanvas({ scheme, booths, teammates, settings, variant }: PresenceCanvasProps) {
  const { t } = useUxLabI18n();
  const boothById = new Map(booths.map(booth => [booth.id, booth]));
  const focus = boothById.get(PRESENCE_LAB_FOCUS_BOOTH) ?? booths[0];
  const focusX = focus ? focus.x + focus.width : PRESENCE_LAB_CANVAS.width / 2;
  const focusY = focus ? focus.y + focus.height / 2 : PRESENCE_LAB_CANVAS.height / 2;
  const spec = presenceMarkerSpec(settings.size);
  const minOpacity = settings.minOpacityPct / 100;
  const groups = groupPresenceByBooth(teammates);
  const schemeName = t(`presence.scheme.${scheme}.name` as const);
  const schemeTitle = t(`presence.scheme.${scheme}.title` as const);

  const layerStyle = {
    width: `${PRESENCE_LAB_CANVAS.width}px`,
    height: `${PRESENCE_LAB_CANVAS.height}px`,
    transform: `scale(var(--pc-zoom)) translate(${-focusX}px, ${-focusY}px)`,
    '--pc-zoom': settings.zoom,
  } as CSSProperties;

  return (
    <figure className="ux-pc" data-presence-scheme={scheme} data-variant={variant}>
      <figcaption className="ux-pc-caption">
        <span className="ux-pc-badge">{schemeName}</span>
        <strong>{schemeTitle}</strong>
        {variant === 'full' ? <span className="ux-pc-desc">{t(`presence.scheme.${scheme}.desc` as const)}</span> : null}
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
          {[...groups.entries()].flatMap(([boothId, members]) => {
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
              const offset = schemeOffset(scheme, index, ordered.length, spec.avatar, booth.width, settings.zoom);
              return (
                <PresenceMarker
                  key={member.id}
                  scheme={scheme}
                  booth={booth}
                  initial={member.initial}
                  hue={member.hue}
                  size={settings.size}
                  outline={settings.outline}
                  opacity={opacity}
                  freshness={presenceFreshness(age, settings.decaySeconds)}
                  offsetX={offset.x}
                  offsetY={offset.y}
                  overlapCount={ordered.length}
                  showLeader={index === ordered.length - 1}
                  label={t('presence.marker.aria', { name: member.name, booth: booth.label, ago: formatPresenceAge(age, t) })}
                />
              );
            });
          })}
        </div>
      </div>
    </figure>
  );
}
