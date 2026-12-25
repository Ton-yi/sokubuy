import type { MapTemplateFile } from '../domain/map-template-file.ts';
import type { CloudMapDraft } from './cloud-map-drafts.ts';
import type { MarketplaceSeriesTag } from './map-marketplace.ts';
import type { MapTemplateOrgRecord } from './map-template-org.ts';

export const HALL_GROUPING_THRESHOLD = 5;

export type InferredSeriesMeta = {
  /** Normalized display label (e.g. "C109", "COMITIA158"), or empty when ungrouped. */
  label: string;
  /** Whether the label comes from explicit team org metadata rather than name inference. */
  explicit: boolean;
  /** Numeric edition order for sorting latest series first when comparable. */
  sortOrder: number;
};

export type HallTemplateSeriesGroup = {
  key: string;
  label: string;
  isUngrouped: boolean;
  sortOrder: number;
  latestSavedAt: string;
  templates: CloudMapDraft[];
};

export type HallTemplatePartition = {
  /** True when < 5 active templates and 0 archived -> render clean flat grid. */
  flat: boolean;
  pinned: CloudMapDraft[];
  seriesGroups: HallTemplateSeriesGroup[];
  archived: CloudMapDraft[];
  activeCount: number;
};

const COMIKET_RE = /(?:^|[\s_\-[\]()【】・／/])(?:C|コミケ|コミックマーケット)\s*([0-9]{2,3})(?=$|[\s_\-[\]()【】・／/日東西南上下前後冬夏]|[^0-9A-Za-z])/i;
const COMITIA_RE = /(?:^|[\s_\-[\]()【】・／/])(?:COMITIA|コミティア)\s*([0-9]{2,3})(?=$|[\s_\-[\]()【】・／/]|[^0-9A-Za-z])/i;
const REITAISAI_RE = /(?:^|[\s_\-[\]()【】・／/])(?:第\s*([0-9]{1,3})\s*回)?\s*(?:博麗神社)?(例大祭|秋季例大祭)\s*([0-9]{1,3})?/i;
const M3_RE = /(?:^|[\s_\-[\]()【】・／/])M3[-‐‑–—\s]*([0-9]{4})\s*([春夏秋冬]|Spring|Autumn|Fall)?/i;
const GENERIC_EVENT_NUM_RE = /(?:^|[\s_\-[\]()【】・／/])((?:Comic1☆?|COMIC1|コミ1|FF|PF|CP|スパコミ|SUPER\s*COMIC\s*CITY|SCC|紅楼夢|サンクリ|砲雷撃戦)\s*[0-9]{1,3})(?=$|[\s_\-[\]()【】・／/]|[^0-9A-Za-z])/i;
const YEAR_SEASON_RE = /(?:^|[\s_\-[\]()【】・／/])(20[2-3][0-9])\s*(春|夏|秋|冬|Spring|Summer|Autumn|Fall|Winter)/i;

/** Converts full-width ASCII / spaces to half-width and collapses internal whitespace. */
export function normalizeTemplateSeriesInput(raw: string): string {
  return raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

/** Infers an event series label (e.g. "C109", "COMITIA158", "M3-2026春") from a template name. */
export function inferTemplateSeriesFromName(name: string): { label: string; sortOrder: number } | null {
  const normalized = normalizeTemplateSeriesInput(name);
  if (!normalized) return null;

  const comiket = COMIKET_RE.exec(normalized);
  if (comiket) {
    const num = Number(comiket[1]);
    if (Number.isFinite(num) && num >= 50 && num <= 999) {
      return { label: `C${num}`, sortOrder: 100_000 + num };
    }
  }

  const comitia = COMITIA_RE.exec(normalized);
  if (comitia) {
    const num = Number(comitia[1]);
    if (Number.isFinite(num) && num >= 1 && num <= 999) {
      return { label: `COMITIA${num}`, sortOrder: 90_000 + num };
    }
  }

  const m3 = M3_RE.exec(normalized);
  if (m3) {
    const year = Number(m3[1]);
    const season = m3[2] ?? '';
    const seasonBonus = /秋|Autumn|Fall/i.test(season) ? 2 : /春|Spring/i.test(season) ? 1 : 0;
    return { label: `M3-${year}${season}`, sortOrder: 80_000 + (year - 2000) * 10 + seasonBonus };
  }

  const reitaisai = REITAISAI_RE.exec(normalized);
  if (reitaisai) {
    const num = Number(reitaisai[1] || reitaisai[3] || 0);
    const base = reitaisai[2];
    const label = num > 0 ? `${base}${num}` : base;
    return { label, sortOrder: 70_000 + num };
  }

  const generic = GENERIC_EVENT_NUM_RE.exec(normalized);
  if (generic) {
    const clean = generic[1].replace(/\s+/g, '');
    const digits = Number(clean.match(/([0-9]{1,3})$/)?.[1] ?? 0);
    return { label: clean, sortOrder: 60_000 + digits };
  }

  const yearSeason = YEAR_SEASON_RE.exec(normalized);
  if (yearSeason) {
    const year = Number(yearSeason[1]);
    const season = yearSeason[2];
    const bonus = /冬|Winter/i.test(season) ? 4 : /秋|Autumn|Fall/i.test(season) ? 3 : /夏|Summer/i.test(season) ? 2 : 1;
    return { label: `${year}${season}`, sortOrder: 50_000 + (year - 2000) * 10 + bonus };
  }

  return null;
}

/** Resolves effective series metadata: manual team org `series` always overrides inferred name series. */
export function resolveTemplateSeries(
  templateName: string,
  org?: Pick<MapTemplateOrgRecord, 'series'> | null,
): InferredSeriesMeta {
  const manual = org?.series ? normalizeTemplateSeriesInput(org.series) : '';
  if (manual) {
    const inferred = inferTemplateSeriesFromName(manual);
    return {
      label: manual,
      explicit: true,
      sortOrder: inferred?.sortOrder ?? 40_000,
    };
  }
  const inferred = inferTemplateSeriesFromName(templateName);
  if (inferred) {
    return { label: inferred.label, explicit: false, sortOrder: inferred.sortOrder };
  }
  return { label: '', explicit: false, sortOrder: -1 };
}

/** Infers marketplace series tag (`comiket` / `comitia` / `other`) without hardcoding Comiket as fallback. */
export function inferMarketplaceSeriesTag(title: string, venueName = '', hallName = ''): MarketplaceSeriesTag {
  const combined = normalizeTemplateSeriesInput(`${title} ${venueName} ${hallName}`);
  if (!combined) return 'other';
  if (COMITIA_RE.test(combined) || /comitia|コミティア/i.test(combined)) return 'comitia';
  if (COMIKET_RE.test(combined) || /comiket|コミケ|コミックマーケット/i.test(combined)) return 'comiket';
  return 'other';
}

function compareDraftRecency(left: CloudMapDraft, right: CloudMapDraft): number {
  const timeCmp = (right.savedAt || '').localeCompare(left.savedAt || '');
  if (timeCmp !== 0) return timeCmp;
  return left.file.name.localeCompare(right.file.name, undefined, { numeric: true });
}

/** Partitions a hall's templates into pinned, series groups (latest first), and archived sections. */
export function partitionHallTemplates(
  templates: readonly CloudMapDraft[],
  orgByDraftId: Readonly<Record<string, MapTemplateOrgRecord | undefined>>,
  ungroupedLabel: string,
): HallTemplatePartition {
  const pinned: CloudMapDraft[] = [];
  const activeUnpinned: CloudMapDraft[] = [];
  const archived: CloudMapDraft[] = [];

  for (const template of templates) {
    const org = orgByDraftId[template.id];
    if (org?.archivedAt) {
      archived.push(template);
    } else if (org?.pinnedAt) {
      pinned.push(template);
    } else {
      activeUnpinned.push(template);
    }
  }

  pinned.sort((a, b) => {
    const pinCmp = (orgByDraftId[b.id]?.pinnedAt ?? '').localeCompare(orgByDraftId[a.id]?.pinnedAt ?? '');
    return pinCmp !== 0 ? pinCmp : compareDraftRecency(a, b);
  });
  archived.sort((a, b) => {
    const archCmp = (orgByDraftId[b.id]?.archivedAt ?? '').localeCompare(orgByDraftId[a.id]?.archivedAt ?? '');
    return archCmp !== 0 ? archCmp : compareDraftRecency(a, b);
  });

  const activeCount = pinned.length + activeUnpinned.length;
  const flat = activeCount < HALL_GROUPING_THRESHOLD && archived.length === 0;

  const groupMap = new Map<string, HallTemplateSeriesGroup>();
  for (const template of activeUnpinned) {
    const meta = resolveTemplateSeries(template.file.name, orgByDraftId[template.id]);
    const isUngrouped = !meta.label;
    const key = isUngrouped ? '__ungrouped__' : meta.label.toLocaleLowerCase();
    let group = groupMap.get(key);
    if (!group) {
      group = {
        key,
        label: isUngrouped ? ungroupedLabel : meta.label,
        isUngrouped,
        sortOrder: meta.sortOrder,
        latestSavedAt: template.savedAt || '',
        templates: [],
      };
      groupMap.set(key, group);
    }
    group.templates.push(template);
    if ((template.savedAt || '') > group.latestSavedAt) {
      group.latestSavedAt = template.savedAt || '';
    }
    if (meta.sortOrder > group.sortOrder) {
      group.sortOrder = meta.sortOrder;
    }
  }

  const seriesGroups = [...groupMap.values()];
  for (const group of seriesGroups) {
    group.templates.sort(compareDraftRecency);
  }
  seriesGroups.sort((left, right) => {
    if (left.isUngrouped !== right.isUngrouped) return left.isUngrouped ? 1 : -1;
    if (left.sortOrder !== right.sortOrder) return right.sortOrder - left.sortOrder;
    const timeCmp = right.latestSavedAt.localeCompare(left.latestSavedAt);
    if (timeCmp !== 0) return timeCmp;
    return left.label.localeCompare(right.label, undefined, { numeric: true });
  });

  return { flat, pinned, seriesGroups, archived, activeCount };
}

/** Builds clean sample booth codes (e.g. `["A-01a", "A-01b"]` or `["A01a", "A01b"]`) for marketplace publish preview. */
export function buildTemplateBoothSamples(file: Pick<MapTemplateFile, 'cells' | 'numbering'>, maxSamples = 2): string[] {
  const hyphenated = file.numbering.format !== 'compact';
  const width = Math.max(1, file.numbering.numberWidth || 2);
  const sep = hyphenated ? '-' : '';
  const sampleCell = file.cells.find(cell => cell.prefix.trim()) ?? file.cells[0];
  if (!sampleCell) {
    return hyphenated ? ['A-01a', 'A-01b'] : ['A01a', 'A01b'];
  }
  const prefix = sampleCell.prefix.trim() || 'A';
  const numStr = String(Math.max(1, sampleCell.number)).padStart(width, '0');
  if (sampleCell.split === 'double' && file.numbering.splitNumbering !== 'increment') {
    return [`${prefix}${sep}${numStr}a`, `${prefix}${sep}${numStr}b`].slice(0, maxSamples);
  }
  const nextStr = String(Math.max(1, sampleCell.number) + 1).padStart(width, '0');
  return [`${prefix}${sep}${numStr}`, `${prefix}${sep}${nextStr}`].slice(0, maxSamples);
}

/** Builds a clean prefilled template name combining event series + hall name (e.g. `"C109 东456"`). */
export function suggestPrefilledTemplateName(hallName: string, eventName?: string | null): string {
  const cleanHall = hallName.trim();
  const series = eventName ? inferTemplateSeriesFromName(eventName)?.label : undefined;
  if (series && cleanHall) {
    return cleanHall.toLowerCase().includes(series.toLowerCase()) ? cleanHall : `${series} ${cleanHall}`;
  }
  return cleanHall;
}
