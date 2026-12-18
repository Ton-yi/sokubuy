import type { CSSProperties } from 'react';
import {
  presenceMarkerSpec,
  presenceOutlineColor,
  type PresenceMarkerSize,
  type PresenceOutlineTone,
} from '../../lib/field-teammate-presence.ts';

export type PresenceScheme = 'a' | 'b' | 'c' | 'd';
export const PRESENCE_SCHEMES: readonly PresenceScheme[] = ['a', 'b', 'c', 'd'];

export interface PresenceBoothRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PresenceMarkerProps {
  scheme: PresenceScheme;
  booth: PresenceBoothRect;
  initial: string;
  hue: number;
  size: PresenceMarkerSize;
  outline: PresenceOutlineTone;
  opacity: number;
  /** Remaining freshness 1 → 0, drives the scheme C ring sweep. */
  freshness: number;
  /** Same-booth fan-out (screen px) when several teammates share one booth. */
  offsetX: number;
  offsetY?: number;
  overlapCount: number;
  /** Scheme D only: draw the shoulder leader line (only the front-most marker of a stack). */
  showLeader?: boolean;
  label: string;
}

const round = (value: number, digits = 3) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/**
 * Where each scheme pins itself on the booth rectangle (map units):
 * A / C sit on the centre, B hangs its tip on the top edge, D perches on the
 * top-right shoulder so the booth number stays clear.
 */
function anchorFor(scheme: PresenceScheme, booth: PresenceBoothRect): { left: number; top: number } {
  switch (scheme) {
    case 'b': return { left: booth.x + booth.width / 2, top: booth.y + 1 };
    case 'd': return { left: booth.x + booth.width - 2, top: booth.y + 2 };
    default: return { left: booth.x + booth.width / 2, top: booth.y + booth.height / 2 };
  }
}

export function PresenceMarker({
  scheme, booth, initial, hue, size, outline, opacity, freshness, offsetX, offsetY = 0, overlapCount, showLeader = true, label,
}: PresenceMarkerProps) {
  const spec = presenceMarkerSpec(size);
  const outlineColor = presenceOutlineColor(outline);
  const anchor = anchorFor(scheme, booth);
  const style = {
    left: `${round(anchor.left, 2)}px`,
    top: `${round(anchor.top, 2)}px`,
    opacity: round(opacity),
    '--pm-dx': `${round(offsetX, 2)}px`,
    '--pm-dy': `${round(offsetY, 2)}px`,
    '--pm-stroke': `${spec.stroke}px`,
    '--pm-font': `${spec.font}px`,
    '--pm-size': `${spec.avatar}px`,
    '--pm-hue': hue,
    '--pm-fresh': round(freshness),
    ...(outlineColor ? { '--pm-outline': outlineColor } : null),
  } as CSSProperties;

  return (
    <span
      className={`ux-pm ux-pm--${scheme}`}
      data-outline={outlineColor ? 'tone' : 'none'}
      data-presence-overlap={overlapCount > 1 ? overlapCount : undefined}
      role="img"
      aria-label={label}
      style={style}
    >
      <span className="ux-pm-scale">
        {scheme === 'd' && showLeader ? <span className="ux-pm-leader" aria-hidden="true" /> : null}
        <span className="ux-pm-body">
          {scheme === 'c' ? <span className="ux-pm-ring" aria-hidden="true" /> : null}
          <span className="ux-pm-avatar" aria-hidden="true">{initial}</span>
          {scheme === 'b' ? <span className="ux-pm-tip" aria-hidden="true" /> : null}
        </span>
      </span>
    </span>
  );
}
