import type { SupportedLocale } from '../../i18n/index.ts';

/**
 * Public Comiket 109 map downloads and promo video tracks for `#promo`.
 * Hall figures mirror `public/downloads/maps/c109/manifest.json`, which
 * `scripts/build-public-c109-maps.mjs` regenerates; update both together.
 */

export type LocalizedText = Readonly<Record<SupportedLocale, string>>;
export type C109EventDay = 1 | 2 | 3;
export type C109HallSlug =
  | 'east123' | 'east123-day3' | 'east7' | 'east7-day3'
  | 'west12' | 'west12-day2' | 'south12' | 'corp';

type C109HallFacts = {
  readonly slug: C109HallSlug;
  readonly days: readonly C109EventDay[];
  readonly prefixRange: string;
  /** Map cells; a cell split into a / b counts once here and twice in `boothCount`. */
  readonly cellCount: number;
  readonly boothCount: number;
  /** Floorplan size in pixels. */
  readonly width: number;
  readonly height: number;
  readonly packageBytes: number;
  readonly plainBytes: number;
  readonly title: LocalizedText;
  readonly scheduleTag: LocalizedText;
  readonly note: LocalizedText;
};

export type C109HallSpec = C109HallFacts & {
  /** Template with the floorplan image embedded. */
  readonly packageUrl: string;
  /** Booth coordinates only. */
  readonly plainUrl: string;
};

const DOWNLOAD_ROOT = '/downloads/maps/c109';

export const C109_EVENT_DAYS: readonly { readonly day: C109EventDay; readonly date: string }[] = [
  { day: 1, date: '2026-12-29' },
  { day: 2, date: '2026-12-30' },
  { day: 3, date: '2026-12-31' },
];

const ALL_DAYS_TAG: LocalizedText = { 'zh-CN': '三天通用 · 12/29–31', ja: '全日程共通 · 12/29–31', en: 'All 3 days · Dec 29–31' };
const DAYS_1_2_TAG: LocalizedText = { 'zh-CN': '第 1・2 天 · 12/29–30', ja: '1・2日目 · 12/29–30', en: 'Days 1 & 2 · Dec 29–30' };
const DAY_3_TAG: LocalizedText = { 'zh-CN': '第 3 天 · 12/31', ja: '3日目 · 12/31', en: 'Day 3 · Dec 31' };

const HALL_FACTS: readonly C109HallFacts[] = [
  {
    slug: 'east123', days: [1, 2], prefixRange: 'ア–ユ', cellCount: 2187, boothCount: 4374,
    width: 2340, height: 880, packageBytes: 527331, plainBytes: 415913,
    title: { 'zh-CN': '东 1・2・3 厅', ja: '東1・2・3ホール', en: 'East Halls 1–3' },
    scheduleTag: DAYS_1_2_TAG,
    note: {
      'zh-CN': '含イ列，共 37 个编号前缀。第 3 天请改用另一份。',
      ja: 'イ列を含む37ブロック。3日目は専用版をお使いください。',
      en: '37 block prefixes, including row イ. Day 3 has its own file.',
    },
  },
  {
    slug: 'east123-day3', days: [3], prefixRange: 'ア–ユ', cellCount: 2135, boothCount: 4270,
    width: 2340, height: 880, packageBytes: 516656, plainBytes: 406046,
    title: { 'zh-CN': '东 1・2・3 厅（第 3 天）', ja: '東1・2・3ホール（3日目）', en: 'East Halls 1–3 (Day 3)' },
    scheduleTag: DAY_3_TAG,
    note: {
      'zh-CN': '第 3 天没有イ列，共 36 个编号前缀。',
      ja: '3日目はイ列がなく、36ブロックです。',
      en: 'Day 3 has no row イ, leaving 36 block prefixes.',
    },
  },
  {
    slug: 'east7', days: [1, 2], prefixRange: 'A–W', cellCount: 1001, boothCount: 2002,
    width: 1220, height: 1320, packageBytes: 292335, plainBytes: 183649,
    title: { 'zh-CN': '东 7 厅', ja: '東7ホール', en: 'East Hall 7' },
    scheduleTag: DAYS_1_2_TAG,
    note: {
      'zh-CN': '含 N、O 列，共 23 个编号前缀。第 3 天请改用另一份。',
      ja: 'N・O列を含む23ブロック。3日目は専用版をお使いください。',
      en: '23 block prefixes, including rows N and O. Day 3 has its own file.',
    },
  },
  {
    slug: 'east7-day3', days: [3], prefixRange: 'A–W', cellCount: 965, boothCount: 1930,
    width: 1220, height: 1320, packageBytes: 282802, plainBytes: 177016,
    title: { 'zh-CN': '东 7 厅（第 3 天）', ja: '東7ホール（3日目）', en: 'East Hall 7 (Day 3)' },
    scheduleTag: DAY_3_TAG,
    note: {
      'zh-CN': '第 3 天没有 N、O 列，共 21 个编号前缀。',
      ja: '3日目はN・O列がなく、21ブロックです。',
      en: 'Day 3 has no rows N and O, leaving 21 block prefixes.',
    },
  },
  {
    slug: 'west12', days: [1, 3], prefixRange: 'あ–め', cellCount: 1476, boothCount: 2952,
    width: 1800, height: 1340, packageBytes: 457875, plainBytes: 280997,
    title: { 'zh-CN': '西 1・2 厅', ja: '西1・2ホール', en: 'West Halls 1–2' },
    scheduleTag: { 'zh-CN': '第 1・3 天 · 12/29、12/31', ja: '1・3日目 · 12/29・12/31', en: 'Days 1 & 3 · Dec 29 & 31' },
    note: {
      'zh-CN': '含き列，共 34 个编号前缀。第 2 天请改用另一份。',
      ja: 'き列を含む34ブロック。2日目は専用版をお使いください。',
      en: '34 block prefixes, including row き. Day 2 has its own file.',
    },
  },
  {
    slug: 'west12-day2', days: [2], prefixRange: 'あ–め', cellCount: 1424, boothCount: 2848,
    width: 1800, height: 1340, packageBytes: 447080, plainBytes: 271122,
    title: { 'zh-CN': '西 1・2 厅（第 2 天）', ja: '西1・2ホール（2日目）', en: 'West Halls 1–2 (Day 2)' },
    scheduleTag: { 'zh-CN': '第 2 天 · 12/30', ja: '2日目 · 12/30', en: 'Day 2 · Dec 30' },
    note: {
      'zh-CN': '第 2 天没有き列，共 33 个编号前缀。',
      ja: '2日目はき列がなく、33ブロックです。',
      en: 'Day 2 has no row き, leaving 33 block prefixes.',
    },
  },
  {
    slug: 'south12', days: [1, 2, 3], prefixRange: 'a–t', cellCount: 885, boothCount: 1770,
    width: 1240, height: 680, packageBytes: 226805, plainBytes: 163415,
    title: { 'zh-CN': '南 1・2 厅', ja: '南1・2ホール', en: 'South Halls 1–2' },
    scheduleTag: ALL_DAYS_TAG,
    note: {
      'zh-CN': '共 20 个编号前缀，三天用同一份。',
      ja: '20ブロック。3日間とも同じファイルを使えます。',
      en: '20 block prefixes. One file covers all three days.',
    },
  },
  {
    slug: 'corp', days: [1, 2, 3], prefixRange: '企', cellCount: 127, boothCount: 127,
    width: 1800, height: 3360, packageBytes: 100579, plainBytes: 19873,
    title: { 'zh-CN': '企业摊位（南 3・4 + 西 3・4 厅）', ja: '企業ブース（南3・4＋西3・4ホール）', en: 'Corporate Booths (South 3–4 + West 3–4)' },
    scheduleTag: ALL_DAYS_TAG,
    note: {
      'zh-CN': '南、西两处的企业摊位合在一张图里，三天用同一份。',
      ja: '南・西の企業ブースを1枚にまとめました。3日間共通です。',
      en: 'South and West corporate booths on one map, for all three days.',
    },
  },
];

export const C109_HALL_SPECS: readonly C109HallSpec[] = HALL_FACTS.map(facts => ({
  ...facts,
  packageUrl: `${DOWNLOAD_ROOT}/c109-${facts.slug}.map-template-package.json`,
  plainUrl: `${DOWNLOAD_ROOT}/c109-${facts.slug}.map-template.json`,
}));

/** The app imports one template per file, so this archive has to be unzipped before importing. */
export const C109_ALL_HALLS_ZIP = {
  url: '/downloads/maps/c109/c109-tokyo-bigsight-all-halls.zip',
  fileName: 'c109-tokyo-bigsight-all-halls.zip',
  bytes: 739337,
  hallCount: 8,
  totalBoothDefs: 20273,
} as const;

export type PromoVideoTrack = {
  readonly src: string;
  readonly poster: string;
  readonly label: string;
  readonly shortLabel: string;
};

export const PROMO_VIDEOS: Readonly<Record<SupportedLocale, PromoVideoTrack>> = {
  'zh-CN': { src: '/promo/sokubuy-v070-promo-zh.mp4', poster: '/promo/promo-poster-zh.jpg', label: '简体中文', shortLabel: '简中' },
  ja: { src: '/promo/sokubuy-v070-promo-ja.mp4', poster: '/promo/promo-poster-ja.jpg', label: '日本語', shortLabel: '日本語' },
  en: { src: '/promo/sokubuy-v070-promo-en.mp4', poster: '/promo/promo-poster-en.jpg', label: 'English', shortLabel: 'EN' },
};

/** Act starts on the shared 144-second timeline; all three tracks use the same cut points. */
export const PROMO_CHAPTERS = [
  { id: 'act0', startSec: 0, timeLabel: '0:00' },
  { id: 'act1', startSec: 10, timeLabel: '0:10' },
  { id: 'act2', startSec: 57, timeLabel: '0:57' },
  { id: 'act3', startSec: 120, timeLabel: '2:00' },
] as const;

export type PromoChapter = (typeof PROMO_CHAPTERS)[number];
export type PromoChapterId = PromoChapter['id'];

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kib = Math.round(bytes / 1024);
  return kib < 1024 ? `${kib} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
