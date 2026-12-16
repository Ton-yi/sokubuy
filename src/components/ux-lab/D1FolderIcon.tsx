import type { CSSProperties } from 'react';
import { BookImage, Circle, Folder, Music, Square, Triangle, type LucideIcon } from 'lucide-react';
import { resolveFolderIcon } from '../../lib/ux-lab-folder-meta.ts';
import type { UxLabFolderIcon, UxLabFolderIconKind, UxLabFolderTone } from '../../lib/ux-lab-types.ts';

const STROKE_WIDTH = 1.85;

type BadgeKind = Extract<UxLabFolderIconKind, 'latin' | 'kana'>;
type LucideKind = Exclude<UxLabFolderIconKind, BadgeKind | 'torii'>;

const LUCIDE_GLYPHS: Record<LucideKind, LucideIcon> = {
  music: Music,
  artbook: BookImage,
  circle: Circle,
  square: Square,
  triangle: Triangle,
  folder: Folder,
};

/** Sample characters shown when a badge kind has no text yet (icon picker, empty drafts). */
const BADGE_SAMPLE: Record<BadgeKind, string> = { latin: 'ABC', kana: 'あ' };

function joinClass(...names: Array<string | false | null | undefined>): string {
  return names.filter(Boolean).join(' ');
}

interface ToriiGlyphProps {
  size: number;
  tone?: UxLabFolderTone;
  className?: string;
}

/**
 * Myōjin-style torii on the lucide 24 × 24 grid, tuned to stay legible at 15–20px:
 * an upswept kasagi, a straight nuki, two slightly splayed pillars and a small gakuzuka tablet.
 */
function ToriiGlyph({ size, tone, className }: ToriiGlyphProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={STROKE_WIDTH}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      data-tone={tone}
      aria-hidden="true"
      focusable="false"
    >
      {/* Kasagi: top beam dipping to the centre with upswept tips */}
      <path d="M2.5 3.8Q12 6.6 21.5 3.8" />
      {/* Nuki: tie beam running through and past both pillars */}
      <path d="M4 10H20" />
      {/* Hashira: pillars leaning slightly inward toward the top */}
      <path d="M6.6 5.2 5.8 20.5" />
      <path d="M17.4 5.2 18.2 20.5" />
      {/* Gakuzuka: centre tablet bridging the two beams */}
      <rect x="10.9" y="6.4" width="2.2" height="2.6" rx="0.4" />
    </svg>
  );
}

export interface FolderIconGlyphProps {
  kind: UxLabFolderIconKind;
  /** Badge characters for `latin` / `kana`; falls back to a sample when blank. */
  badgeText?: string;
  size?: number;
  tone?: UxLabFolderTone;
  className?: string;
}

/** Renders one icon kind as-is (no validation); use `D1FolderIcon` for stored folder data. */
export function FolderIconGlyph({ kind, badgeText, size = 16, tone, className }: FolderIconGlyphProps) {
  if (kind === 'latin' || kind === 'kana') {
    const text = (badgeText ?? '').trim() || BADGE_SAMPLE[kind];
    const style = { '--ux-ficon-size': `${size}px` } as CSSProperties;
    return (
      <span
        className={joinClass('ux-ficon-badge', className)}
        data-kind={kind}
        data-chars={[...text].length}
        data-tone={tone}
        style={style}
        aria-hidden="true"
      >
        {text}
      </span>
    );
  }
  const iconClass = joinClass('ux-tone-icon', className);
  if (kind === 'torii') return <ToriiGlyph size={size} tone={tone} className={iconClass} />;
  const Glyph = LUCIDE_GLYPHS[kind] ?? Folder;
  return (
    <Glyph
      size={size}
      strokeWidth={STROKE_WIDTH}
      className={iconClass}
      data-tone={tone}
      aria-hidden="true"
      focusable="false"
    />
  );
}

export interface D1FolderIconProps {
  icon?: UxLabFolderIcon;
  tone?: UxLabFolderTone;
  size?: number;
  className?: string;
}

/** Folder icon resolved through the domain validator: invalid or missing data falls back to `folder`. */
export function D1FolderIcon({ icon, tone, size = 16, className }: D1FolderIconProps) {
  const resolved = resolveFolderIcon({ icon });
  return (
    <FolderIconGlyph
      kind={resolved.kind}
      badgeText={resolved.badgeText}
      size={size}
      tone={tone}
      className={className}
    />
  );
}

export default D1FolderIcon;
