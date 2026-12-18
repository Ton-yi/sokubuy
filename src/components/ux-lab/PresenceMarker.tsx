import type { CSSProperties } from 'react';
import {
  presenceMarkerSpec,
  presenceOutlineColor,
  type PresenceMarkerSize,
  type PresenceOutlineTone,
} from '../../lib/field-teammate-presence.ts';

export interface PresenceBoothRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PresenceMarkerProps {
  booth: PresenceBoothRect;
  initial: string;
  hue: number;
  size: PresenceMarkerSize;
  outline: PresenceOutlineTone;
  /** Final opacity (decay + close-zoom cap), resolved by the caller. */
  opacity: number;
  /** Remaining freshness 1 → 0; drives the ring sweep. */
  freshness: number;
  /** Same-booth fan-out (screen px) when several teammates share one booth. */
  offsetX: number;
  overlapCount: number;
  label: string;
}

const round = (value: number, digits = 3) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/**
 * Finalized teammate marker — Scheme C「双环进度气息圈 / 鮮度リング」.
 *
 * An avatar centred on its booth with a hairline ring that sweeps closed as the
 * report ages (`freshness` 1 → 0). With an outline tone the ring takes that soft
 * colour; by default it stays a paper-white arc. The marker counter-scales against
 * the canvas `--pc-zoom`, so it keeps one screen size at every zoom level.
 */
export function PresenceMarker({
  booth, initial, hue, size, outline, opacity, freshness, offsetX, overlapCount, label,
}: PresenceMarkerProps) {
  const spec = presenceMarkerSpec(size);
  const outlineColor = presenceOutlineColor(outline);
  const style = {
    left: `${round(booth.x + booth.width / 2, 2)}px`,
    top: `${round(booth.y + booth.height / 2, 2)}px`,
    opacity: round(opacity),
    '--pm-dx': `${round(offsetX, 2)}px`,
    '--pm-stroke': `${spec.stroke}px`,
    '--pm-font': `${spec.font}px`,
    '--pm-size': `${spec.avatar}px`,
    '--pm-hue': hue,
    '--pm-fresh': round(freshness),
    ...(outlineColor ? { '--pm-outline': outlineColor } : null),
  } as CSSProperties;

  return (
    <span
      className="ux-pm"
      data-outline={outlineColor ? 'tone' : 'none'}
      data-presence-overlap={overlapCount > 1 ? overlapCount : undefined}
      role="img"
      aria-label={label}
      style={style}
    >
      <span className="ux-pm-scale">
        <span className="ux-pm-body">
          <span className="ux-pm-ring" aria-hidden="true" />
          <span className="ux-pm-avatar" aria-hidden="true">{initial}</span>
        </span>
      </span>
    </span>
  );
}
