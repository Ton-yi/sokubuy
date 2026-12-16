import type { CSSProperties } from 'react';
import {
  createDefaultDualBannerCrop,
  cropToCssImageTransform,
  type DualAspectBannerCrop,
  type NormCropRect,
} from '../../lib/ux-lab-crop.ts';
import type { UxLabArtworkMotif, UxLabPalette } from '../../lib/ux-lab-types.ts';
import { MotifFeature, MotifGlyph, MotifGround } from './artwork-motifs.tsx';

export type EventArtworkAspect = 'landscape' | 'portrait' | 'source';

export interface EventArtworkProps {
  motif: UxLabArtworkMotif;
  palette: UxLabPalette;
  /** Poster code used for the oversized watermark and badge pill, e.g. `C109` / `CT158`. */
  code: string;
  crop?: DualAspectBannerCrop;
  aspect?: EventArtworkAspect;
  /** Optional uploaded master image; uses exactly the same normalized crop rectangles. */
  customUrl?: string;
  /** Accessible label. Omit when the surrounding card already names the event. */
  label?: string;
  className?: string;
}

/** Master artwork is authored at 4:3 (400 × 300 units), matching the 1600 × 1200 fixture source. */
const VIEW_W = 400;
const VIEW_H = 300;
const DEFAULT_CROP = createDefaultDualBannerCrop({ width: 1600, height: 1200 });
const FULL_RECT: NormCropRect = { x: 0, y: 0, width: 1, height: 1 };

const GRID_PATH = (() => {
  const parts: string[] = [];
  for (let x = 25; x < VIEW_W; x += 25) parts.push(`M${x} 0V${VIEW_H}`);
  for (let y = 25; y < VIEW_H; y += 25) parts.push(`M0 ${y}H${VIEW_W}`);
  return parts.join('');
})();

function canvasStyle(rect: NormCropRect): CSSProperties {
  const css = cropToCssImageTransform(rect);
  return { width: css.widthPct, height: css.heightPct, left: css.leftPct, top: css.topPct };
}

function pickRect(crop: DualAspectBannerCrop | undefined, aspect: EventArtworkAspect): NormCropRect {
  if (aspect === 'source') return FULL_RECT;
  const source = crop ?? DEFAULT_CROP;
  return aspect === 'portrait' ? source.portrait : source.landscape;
}

function safeCode(code: string): string {
  const trimmed = (code ?? '').trim();
  return trimmed ? trimmed.slice(0, 8).toUpperCase() : 'SOKU';
}

export function EventArtwork({
  motif,
  palette,
  code,
  crop,
  aspect = 'landscape',
  customUrl,
  label,
  className,
}: EventArtworkProps) {
  const rect = pickRect(crop, aspect);
  const style = canvasStyle(rect);
  const mark = safeCode(code);
  const markSize = Math.min(116, Math.round(560 / Math.max(mark.length, 1)));
  const metaLength = mark.length > 4 ? 94 : undefined;
  const pillLength = mark.length > 5 ? 56 : undefined;
  const rootClass = ['ux-art', 'ux-art-frame', className].filter(Boolean).join(' ');

  return (
    <div
      className={rootClass}
      data-palette={palette}
      data-aspect={aspect}
      data-motif={motif}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {customUrl ? (
        <img className="ux-art-canvas ux-art-photo" src={customUrl} alt="" draggable={false} style={style} />
      ) : (
        <svg
          className="ux-art-canvas"
          style={style}
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          preserveAspectRatio="xMidYMid slice"
          aria-hidden="true"
          focusable="false"
        >
          {/* Paper + registration hairline grid */}
          <rect className="ux-art-paper" width={VIEW_W} height={VIEW_H} />
          <path className="ux-art-hair" d={GRID_PATH} />

          {/* Diagonal deep block + parallel accent guide (bottom-left → top-right) */}
          <polygon className="ux-art-deep" points="236,0 400,0 400,300 150,300" />
          <polygon className="ux-art-accent" points="214,0 224,0 138,300 128,300" />

          {/* Oversized code watermark: ink on paper, outline on the deep block */}
          <text className="ux-art-type ux-art-mark" x="20" y="244" fontSize={markSize}>{mark}</text>
          <text className="ux-art-type ux-art-mark-line" x="20" y="244" fontSize={markSize}>{mark}</text>

          {/* Hall architecture & motif feature (landscape-weighted, right side) */}
          <MotifFeature motif={motif} />
          <MotifGround motif={motif} />

          {/* Landscape-only meta column (x < 120) */}
          <rect className="ux-art-accent" x="24" y="60" width="30" height="4" rx="1" />
          <text className="ux-art-type ux-art-meta" x="24" y="94" fontSize="25" textLength={metaLength}
            lengthAdjust={metaLength ? 'spacingAndGlyphs' : undefined}>{mark}</text>
          <path className="ux-art-rule" d="M24 106H112M24 112H84" />
          {[0, 1, 2, 3].map(i => (
            <rect key={i} className={i === 1 ? 'ux-art-marker' : 'ux-art-ink'} x={24 + i * 12} y="122" width="7" height="7" rx="1.2" />
          ))}

          {/* Portrait-only top booth marker strip (y < 46) */}
          {[0, 1, 2, 3, 4, 5, 6].map(i => (
            <rect key={i} className="ux-art-marker" x={146 + i * 18} y="22" width="8" height="8" rx="1.5"
              opacity={i % 3 === 1 ? 1 : 0.62} />
          ))}

          {/* Core badge + code pill: the shared anchor visible in both crops */}
          <circle className="ux-art-badge" cx="200" cy="116" r="34" />
          <circle className="ux-art-badge-ring" cx="200" cy="116" r="40" />
          <g className="ux-art-glyph"><MotifGlyph motif={motif} /></g>
          <rect className="ux-art-ink" x="164" y="160" width="72" height="22" rx="11" />
          <text className="ux-art-type ux-art-pill" x="200" y="175.5" fontSize="12.5" textAnchor="middle"
            textLength={pillLength} lengthAdjust={pillLength ? 'spacingAndGlyphs' : undefined}>{mark}</text>

          {/* Portrait-only bottom ticket band (y > 258) */}
          <rect className="ux-art-band" x="0" y="262" width={VIEW_W} height="38" />
          <path className="ux-art-band-rule" d="M132 268H268" />
          <rect className="ux-art-spark" x="138" y="279" width="8" height="8" rx="1.5" />
          <rect className="ux-art-spark" x="254" y="279" width="8" height="8" rx="1.5" />
          <text className="ux-art-type ux-art-band-text" x="200" y="289" fontSize="14" textAnchor="middle">{mark}</text>
        </svg>
      )}
    </div>
  );
}

export default EventArtwork;
