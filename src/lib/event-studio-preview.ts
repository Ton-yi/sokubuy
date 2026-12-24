/**
 * Pure, DOM-free domain helpers for Wave C3:
 * - Event Studio 02 live interactive previews (Runner selector bar simplification,
 *   live short-link slug bar split, priority display booth strip)
 * - Map Matrix 03 deepening (parsed template package summary & oldCode -> newCode
 *   moved-booth diff summary)
 */

import {
  DEFAULT_PRIORITY_DISPLAY_STYLE,
  FIVE_TIER_PRIORITIES,
  resolvePriorityDisplayTier,
  THREE_TIER_PRIORITIES,
  type DemandPriority,
  type EventPriorityMode,
  type ResolvedPriorityDisplayStyle,
  type PriorityDisplayTone,
} from '../domain/priority.ts';

export interface RunnerPreviewDayInput {
  date: string;
  label?: string;
  halls: readonly string[];
}

export type RunnerSelectorOutcome =
  | 'empty'
  | 'collapsed'
  | 'days_hidden'
  | 'halls_hidden'
  | 'both_shown';

export interface RunnerSelectorPreviewState {
  dayCount: number;
  activeDate: string | null;
  activeHalls: readonly string[];
  showDays: boolean;
  showHalls: boolean;
  collapsed: boolean;
  outcome: RunnerSelectorOutcome;
}

export function summarizeRunnerSelectorBar(
  days: readonly RunnerPreviewDayInput[],
  activeDate: string | null | undefined,
  autoSimplify = true,
): RunnerSelectorPreviewState {
  const validDays = days.filter(day => Boolean(day.date));
  const picked = validDays.find(day => day.date === activeDate) ?? validDays[0] ?? null;
  const activeHalls = picked ? picked.halls.filter(Boolean) : [];
  const dayCount = validDays.length;

  if (!picked || activeHalls.length === 0) {
    return {
      dayCount,
      activeDate: picked?.date ?? null,
      activeHalls,
      showDays: dayCount > 1 || (!autoSimplify && dayCount > 0),
      showHalls: false,
      collapsed: false,
      outcome: 'empty',
    };
  }

  const singleDay = dayCount <= 1;
  const singleHall = activeHalls.length <= 1;
  const collapsed = autoSimplify && singleDay && singleHall;
  const showDays = !autoSimplify || !singleDay;
  const showHalls = !autoSimplify || !singleHall;

  let outcome: RunnerSelectorOutcome;
  if (collapsed) outcome = 'collapsed';
  else if (!showDays) outcome = 'days_hidden';
  else if (!showHalls) outcome = 'halls_hidden';
  else outcome = 'both_shown';

  return {
    dayCount,
    activeDate: picked.date,
    activeHalls,
    showDays,
    showHalls,
    collapsed,
    outcome,
  };
}

export interface CleanUrlHighlightParts {
  prefix: string;
  highlight: string;
  fullUrl: string;
}

export function splitCleanUrlHighlight(fullUrl: string, slug: string): CleanUrlHighlightParts {
  const cleanUrl = fullUrl.trim();
  const cleanSlug = slug.trim();
  if (!cleanUrl || !cleanSlug) {
    return { prefix: cleanUrl, highlight: '', fullUrl: cleanUrl };
  }
  const idx = cleanUrl.lastIndexOf(cleanSlug);
  if (idx < 0) {
    return { prefix: cleanUrl, highlight: '', fullUrl: cleanUrl };
  }
  return {
    prefix: cleanUrl.slice(0, idx),
    highlight: cleanUrl.slice(idx),
    fullUrl: cleanUrl,
  };
}

export interface PriorityPreviewSampleBooth {
  boothCode: string;
  priority: DemandPriority | null;
  label: string;
  tone: PriorityDisplayTone | null;
}

const SAMPLE_BOOTH_CODES = ['東A-12a', '西あ-04b', '南ソ-11ab', '東C-08a', '西う-19b'] as const;

export function buildPriorityPreviewSamples(
  mode: EventPriorityMode,
  style: ResolvedPriorityDisplayStyle = DEFAULT_PRIORITY_DISPLAY_STYLE,
  locale: 'zh-CN' | 'ja' | 'en' = 'zh-CN',
): PriorityPreviewSampleBooth[] {
  if (mode === 'off') {
    return SAMPLE_BOOTH_CODES.slice(0, 3).map(boothCode => ({
      boothCode,
      priority: null,
      label: '',
      tone: null,
    }));
  }
  const tiers = mode === 'five_tier' ? FIVE_TIER_PRIORITIES : THREE_TIER_PRIORITIES;
  return tiers.map((priority, index) => {
    const resolved = resolvePriorityDisplayTier(priority, mode, style, locale);
    return {
      boothCode: SAMPLE_BOOTH_CODES[index] ?? `A-0${index + 1}a`,
      priority,
      label: resolved.label,
      tone: resolved.tone,
    };
  });
}

export interface ParsedTemplateHallSummary {
  name: string;
  boothCount: number;
  halfBoothCount: number;
}

export interface ParsedTemplatePackageSummary {
  fileName: string;
  hallCount: number;
  totalBooths: number;
  totalHalfBooths: number;
  halls: ParsedTemplateHallSummary[];
}

export function summarizeParsedTemplatePackage(
  templates: readonly {
    name?: string | null;
    hallName?: string | null;
    cells: readonly { split?: string | null }[];
  }[],
  fileName: string,
): ParsedTemplatePackageSummary {
  const halls: ParsedTemplateHallSummary[] = templates.map((item, idx) => {
    let boothCount = 0;
    let halfBoothCount = 0;
    for (const cell of item.cells) {
      if (cell.split === 'double') {
        boothCount += 2;
        halfBoothCount += 2;
      } else {
        boothCount += 1;
      }
    }
    return {
      name: item.hallName?.trim() || item.name?.trim() || `#${idx + 1}`,
      boothCount,
      halfBoothCount,
    };
  });
  return {
    fileName: fileName.trim() || 'template.zip',
    hallCount: halls.length,
    totalBooths: halls.reduce((sum, h) => sum + h.boothCount, 0),
    totalHalfBooths: halls.reduce((sum, h) => sum + h.halfBoothCount, 0),
    halls,
  };
}

export interface MovedBoothReplacementDiff {
  boothId: string;
  oldCode: string;
  newCode: string;
  affectedTasks: number;
}

export function computeMovedBoothPreview(
  oldBooths: readonly { id: string; code: string }[],
  newBooths: readonly { id: string; code: string }[],
  taskCountsByBoothId?: ReadonlyMap<string, number>,
): MovedBoothReplacementDiff[] {
  const newById = new Map(newBooths.map(b => [b.id, b.code]));
  const diffs: MovedBoothReplacementDiff[] = [];
  for (const oldBooth of oldBooths) {
    const nextCode = newById.get(oldBooth.id);
    if (!nextCode || nextCode === oldBooth.code) continue;
    diffs.push({
      boothId: oldBooth.id,
      oldCode: oldBooth.code,
      newCode: nextCode,
      affectedTasks: taskCountsByBoothId?.get(oldBooth.id) ?? 0,
    });
  }
  return diffs.sort((a, b) => b.affectedTasks - a.affectedTasks || a.oldCode.localeCompare(b.oldCode, 'ja', { numeric: true }));
}
