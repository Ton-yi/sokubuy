import type { ReactNode } from 'react';
import type { UxLabArtworkMotif } from '../../lib/ux-lab-types.ts';

/*
 * Motif layers for the 400 × 300 (4:3) master artwork.
 * - Glyph: sits inside the central badge (200, 116) → survives both 16:9 and 9:16 crops.
 * - Feature: upper-right "deep" block (x 255–390, y 50–180) → mostly landscape-only.
 * - Ground: lower-right hall geometry (x 190–392, y 190–248) → landscape plus a sliver in portrait.
 * All colors resolve through `.ux-art-*` classes (OKLCH tokens in ux-lab-base.css).
 */

const INK = 'ux-art-ink';
const LINE = 'ux-art-line';
const OD = 'ux-art-od';
const ODL = 'ux-art-odl';
const SPARK = 'ux-art-spark';
const PAPER = 'ux-art-paperfill';

const range = (count: number) => Array.from({ length: count }, (_, index) => index);

export function MotifGlyph({ motif }: { motif: UxLabArtworkMotif }): ReactNode {
  switch (motif) {
    case 'comiket':
      return <>
        <path className={INK} d="M180 102H220L207 124H193Z" />
        <path className={LINE} d="M196 124V134M204 124V134M186 134H214" />
      </>;
    case 'comitia':
      return <>
        <path className={INK} d="M200 94L213 117L200 136L187 117Z" />
        <circle className={PAPER} cx="200" cy="113" r="2.6" />
        <path className="ux-art-paperline" d="M200 116V131" />
      </>;
    case 'vocalo':
      return <>{[14, 26, 34, 22, 12].map((h, i) => (
        <rect key={i} className={INK} x={184 + i * 7} y={116 - h / 2} width="4" height={h} rx="2" />
      ))}</>;
    case 'music':
      return <>
        <circle className={LINE} cx="200" cy="116" r="18" />
        <circle className={INK} cx="200" cy="116" r="7" />
        <circle className={PAPER} cx="200" cy="116" r="2.2" />
      </>;
    case 'shrine':
      return <>
        <path className={INK} d="M180 101Q200 97 220 101V106H180Z" />
        <rect className={INK} x="185" y="110" width="30" height="3.5" />
        <rect className={INK} x="188" y="104" width="4" height="30" />
        <rect className={INK} x="208" y="104" width="4" height="30" />
      </>;
    default:
      return <>{range(9).map(i => (
        <rect key={i} className={i === 4 ? SPARK : INK} x={186 + (i % 3) * 10} y={102 + Math.floor(i / 3) * 10} width="8" height="8" rx="1.5" />
      ))}</>;
  }
}

export function MotifFeature({ motif }: { motif: UxLabArtworkMotif }): ReactNode {
  switch (motif) {
    case 'comiket':
      return <>
        <circle className={SPARK} cx="356" cy="62" r="20" />
        {[276, 306, 336, 366].map(c => (
          <g key={c}>
            <path className={OD} d={`M${c - 14} 84H${c + 14}L${c + 6} 108H${c - 6}Z`} />
            <path className={ODL} d={`M${c} 108V146`} />
          </g>
        ))}
        <rect className={OD} x="258" y="146" width="124" height="8" rx="1" />
      </>;
    case 'comitia':
      return <>
        {[-9, -3, 5].map((deg, i) => (
          <rect key={deg} className={i === 2 ? OD : ODL} x="286" y="66" width="70" height="92" rx="3"
            transform={`rotate(${deg} 321 112)`} opacity={i === 2 ? 0.9 : 1} />
        ))}
        {range(5).map(i => <path key={i} className="ux-art-deepline" d={`M296 ${84 + i * 13}H346`} transform="rotate(5 321 112)" />)}
        <circle className={SPARK} cx="372" cy="70" r="10" />
      </>;
    case 'vocalo':
      return <>
        {[18, 32, 48].map(r => <circle key={r} className={ODL} cx="318" cy="112" r={r} />)}
        <circle className={SPARK} cx="318" cy="112" r="8" />
        <path className={ODL} d="M256 112L266 98L276 128L286 88L296 136L306 104M330 120L340 92L350 132L360 100L370 124L382 112" />
      </>;
    case 'music':
      return <>
        <circle className={OD} cx="326" cy="110" r="56" opacity="0.18" />
        {[56, 42, 28].map(r => <circle key={r} className={ODL} cx="326" cy="110" r={r} />)}
        <circle className={SPARK} cx="326" cy="110" r="12" />
        <circle className="ux-art-deep" cx="326" cy="110" r="3" />
      </>;
    case 'shrine':
      return <>
        <circle className={SPARK} cx="320" cy="62" r="26" />
        <path className={OD} d="M258 82Q320 70 386 82L382 93Q320 84 262 93Z" />
        <rect className={OD} x="274" y="106" width="94" height="7" />
        <rect className={OD} x="284" y="92" width="9" height="74" />
        <rect className={OD} x="350" y="92" width="9" height="74" />
      </>;
    default:
      return <>
        {range(12).map(i => (
          <rect key={i} className={OD} x={262 + (i % 4) * 30} y={68 + Math.floor(i / 4) * 26} width="22" height="12" rx="2"
            opacity={(i + Math.floor(i / 4)) % 3 === 0 ? 1 : 0.55} />
        ))}
        <circle className={SPARK} cx="371" cy="154" r="8" />
      </>;
  }
}

export function MotifGround({ motif }: { motif: UxLabArtworkMotif }): ReactNode {
  switch (motif) {
    case 'comiket': {
      const saw = range(10).map(i => `L${206 + i * 18} ${i % 2 === 0 ? 198 : 212}`).join('');
      return <>
        <path className={ODL} d={`M196 212${saw}L386 212`} />
        <rect className={ODL} x="196" y="212" width="190" height="30" />
        {range(6).map(i => <path key={i} className={ODL} d={`M${222 + i * 28} 212V242`} />)}
      </>;
    }
    case 'comitia':
      return <>{range(12).map(i => (
        <rect key={i} className={i % 3 === 0 ? OD : ODL} x={200 + i * 15} y={i % 2 ? 204 : 196} width="11" height={i % 2 ? 40 : 48} rx="1.5" />
      ))}</>;
    case 'vocalo':
      return <>{range(16).map(i => {
        const h = 10 + ((i * 7) % 11) * 3.4;
        return <rect key={i} className={i % 5 === 2 ? SPARK : OD} x={198 + i * 12} y={246 - h} width="7" height={h} rx="2" />;
      })}</>;
    case 'music':
      return <>
        {range(5).map(i => <path key={i} className={ODL} d={`M194 ${204 + i * 9}H392`} />)}
        {[222, 258, 294, 330, 366].map((x, i) => (
          <g key={x}>
            <ellipse className={i === 2 ? SPARK : OD} cx={x} cy={240 - i * 9} rx="6" ry="4.5" transform={`rotate(-18 ${x} ${240 - i * 9})`} />
            <path className={ODL} d={`M${x + 5.5} ${238 - i * 9}V${208 - i * 9}`} />
          </g>
        ))}
      </>;
    case 'shrine':
      return <>{range(4).map(i => (
        <rect key={i} className={i === 0 ? SPARK : OD} x={300 - 26 - i * 22} y={198 + i * 12} width={52 + i * 44} height="9" rx="1" opacity={i === 0 ? 1 : 0.85} />
      ))}</>;
    default:
      return <>
        {range(13).map(i => <path key={i} className={ODL} d={`M${198 + i * 16} 196V244`} />)}
        {[196, 220, 244].map(y => <path key={y} className={ODL} d={`M198 ${y}H390`} />)}
        <rect className={SPARK} x="278" y="204" width="16" height="10" rx="1.5" />
      </>;
  }
}
