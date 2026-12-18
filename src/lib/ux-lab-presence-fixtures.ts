/**
 * Fixtures for the #ux-lab teammate presence prototype: a dense doujin-event
 * hall (back-to-back booth islands), purchased / to-do booth tones, teammates
 * scattered across the hall (including a same-booth overlap) and the map list
 * used by the "select map & route" panel preview.
 */

export type PresenceBoothState = 'bought' | 'todo' | 'idle';

export interface PresenceLabBooth {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  state: PresenceBoothState;
}

export interface PresenceLabTeammate {
  id: string;
  name: string;
  /** One or two glyphs drawn inside the avatar. */
  initial: string;
  /** OKLCH hue (0-360) for the avatar fill. */
  hue: number;
  boothId: string;
  /** Age of the report when the scrubber sits at 0 s. */
  baseSecondsAgo: number;
}

export interface PresenceLabMapMember {
  id: string;
  name: string;
  initial: string;
  hue: number;
  booth: string;
  secondsAgo: number;
}

export interface PresenceLabMap {
  id: string;
  nameZh: string;
  nameJa: string;
  boothCount: number;
  members: PresenceLabMapMember[];
}

export const PRESENCE_LAB_BOOTH_W = 36;
export const PRESENCE_LAB_BOOTH_H = 22;
const ISLAND_GAP = 30;
const CROSS_AISLE = 20;
const MARGIN = 26;
const ISLAND_BLOCKS = ['ア', 'イ', 'ウ', 'エ', 'オ', 'カ'] as const;
const ROWS_PER_ISLAND = 8;

export const PRESENCE_LAB_CANVAS = {
  width: MARGIN * 2 + ISLAND_BLOCKS.length * (PRESENCE_LAB_BOOTH_W * 2 + ISLAND_GAP) - ISLAND_GAP,
  height: MARGIN * 2 + ROWS_PER_ISLAND * PRESENCE_LAB_BOOTH_H + CROSS_AISLE,
} as const;

/** Deterministic pseudo-random tone so SSR and client render identically. */
function boothState(block: number, col: number, row: number): PresenceBoothState {
  const n = (block * 31 + col * 17 + row * 7) % 11;
  if (n === 0 || n === 5) return 'bought';
  if (n === 3 || n === 8) return 'todo';
  return 'idle';
}

export function createPresenceLabBooths(): PresenceLabBooth[] {
  const booths: PresenceLabBooth[] = [];
  ISLAND_BLOCKS.forEach((block, blockIndex) => {
    const islandX = MARGIN + blockIndex * (PRESENCE_LAB_BOOTH_W * 2 + ISLAND_GAP);
    for (let col = 0; col < 2; col += 1) {
      for (let row = 0; row < ROWS_PER_ISLAND; row += 1) {
        // Booths count down one side of the island and back up the other.
        const number = col === 0 ? row + 1 : ROWS_PER_ISLAND * 2 - row;
        const label = `${block}${String(number).padStart(2, '0')}`;
        booths.push({
          id: `${block}-${String(number).padStart(2, '0')}`,
          label,
          x: islandX + col * PRESENCE_LAB_BOOTH_W,
          y: MARGIN + row * PRESENCE_LAB_BOOTH_H + (row >= ROWS_PER_ISLAND / 2 ? CROSS_AISLE : 0),
          width: PRESENCE_LAB_BOOTH_W,
          height: PRESENCE_LAB_BOOTH_H,
          state: boothState(blockIndex, col, row),
        });
      }
    }
  });
  return booths;
}

export const PRESENCE_LAB_TEAMMATES: readonly PresenceLabTeammate[] = [
  { id: 'tm-mio', name: 'みお', initial: 'み', hue: 18, boothId: 'ウ-03', baseSecondsAgo: 0 },
  { id: 'tm-haru', name: 'ハル', initial: 'ハ', hue: 210, boothId: 'ウ-03', baseSecondsAgo: 4 },
  { id: 'tm-ken', name: 'Ken', initial: 'K', hue: 150, boothId: 'ウ-03', baseSecondsAgo: 9 },
  { id: 'tm-rin', name: '凛', initial: '凛', hue: 300, boothId: 'イ-13', baseSecondsAgo: 2 },
  { id: 'tm-sora', name: 'そら', initial: 'そ', hue: 240, boothId: 'エ-06', baseSecondsAgo: 12 },
  { id: 'tm-yu', name: 'ユウ', initial: 'ユ', hue: 95, boothId: 'オ-11', baseSecondsAgo: 20 },
  { id: 'tm-ao', name: '蒼', initial: '蒼', hue: 190, boothId: 'ア-07', baseSecondsAgo: 6 },
  { id: 'tm-maki', name: 'まき', initial: 'ま', hue: 60, boothId: 'カ-02', baseSecondsAgo: 45 },
  { id: 'tm-tomo', name: 'Tomo', initial: 'T', hue: 270, boothId: 'エ-14', baseSecondsAgo: 1 },
  { id: 'tm-tsumugi', name: '紬', initial: '紬', hue: 340, boothId: 'エ-14', baseSecondsAgo: 15 },
];

/** Booth around which the zoom pivots (the busiest cluster). */
export const PRESENCE_LAB_FOCUS_BOOTH = 'ウ-03';

function member(id: string, name: string, initial: string, hue: number, booth: string, secondsAgo: number): PresenceLabMapMember {
  return { id, name, initial, hue, booth, secondsAgo };
}

export const PRESENCE_LAB_MAPS: readonly PresenceLabMap[] = [
  {
    id: 'map-east-123', nameZh: '东 1-3 馆', nameJa: '東 1-3 ホール', boothCount: 1480,
    members: [
      member('e1-sato', 'さと', 'さ', 30, 'A-12a', 8),
      member('e1-nao', 'なお', 'な', 220, 'C-40b', 52),
    ],
  },
  {
    id: 'map-east-456', nameZh: '东 4-6 馆', nameJa: '東 4-6 ホール', boothCount: 1620,
    members: PRESENCE_LAB_TEAMMATES.slice(0, 8).map(item =>
      member(item.id, item.name, item.initial, item.hue, item.boothId.replace('-', ''), item.baseSecondsAgo + 3)),
  },
  {
    id: 'map-west-12', nameZh: '西 1-2 馆', nameJa: '西 1-2 ホール', boothCount: 980,
    members: [
      member('w-tomo', 'Tomo', 'T', 270, 'あ-21a', 5),
      member('w-tsumugi', '紬', '紬', 340, 'あ-21b', 18),
      member('w-kai', 'カイ', 'カ', 120, 'け-07a', 75),
      member('w-ema', 'えま', 'え', 0, 'す-33b', 140),
    ],
  },
  { id: 'map-corporate', nameZh: '企业摊位', nameJa: '企業ブース', boothCount: 220, members: [] },
];

/** Lab scrubber range (seconds since the scenario starts). */
export const PRESENCE_LAB_ELAPSED_MAX = 180;
export const PRESENCE_LAB_ZOOM_MIN = 0.6;
export const PRESENCE_LAB_ZOOM_MAX = 3;
export const PRESENCE_LAB_ZOOM_OVERVIEW = 0.9;
export const PRESENCE_LAB_ZOOM_CLOSE = 2.4;
export const PRESENCE_LAB_STACK_MAX = 4;
