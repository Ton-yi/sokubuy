import type { AppliedActivityMapTemplate } from './activity-map-template-selection.ts';
import type { CloudMapDraft } from './cloud-map-drafts.ts';
import type { MapReplacementPreview } from './event-maps.ts';

export type ActivityTemplateTab = 'applied' | 'all';
export type ManualActivityTemplateTab = { tab: ActivityTemplateTab; hallId: string };

type TeamTemplate = CloudMapDraft & { localOnly?: true };

/**
 * Smart default for the hall template tabs. Returns `undefined` while the
 * activity data is still loading so callers keep the last settled tab instead
 * of flashing between tabs during a reload.
 */
export function preferredActivityTemplateTab(appliedCount: number, allCount: number, loading = false): ActivityTemplateTab | undefined {
  if (loading) return undefined;
  return appliedCount === 0 && allCount > 0 ? 'all' : 'applied';
}

/**
 * A manual tab click stays active for the same hall (including across loading
 * flickers and `currentDay` switches); changing halls returns to the smart default.
 */
export function resolveActivityTemplateTab(manual: ManualActivityTemplateTab | undefined, hallId: string,
  preferred: ActivityTemplateTab | undefined, settled: ActivityTemplateTab): ActivityTemplateTab {
  if (manual && manual.hallId === hallId) return manual.tab;
  return preferred ?? settled;
}

const isLocalOnly = (template: TeamTemplate) => Boolean('localOnly' in template && template.localOnly);

/** The newest synced team template for an applied snapshot, only when it is a later revision. */
export function newerTeamTemplate(applied: Pick<CloudMapDraft, 'id' | 'revision'>, teamTemplates: readonly TeamTemplate[]): CloudMapDraft | undefined {
  const latest = teamTemplates.find(template => template.id === applied.id && !isLocalOnly(template));
  return latest && latest.revision > applied.revision ? latest : undefined;
}

export function appliedUseOnDay(uses: readonly AppliedActivityMapTemplate[], day: string | null) {
  return uses.find(use => use.eventDay === day);
}

export function eventDayLabel(dayNumber: number | undefined, eventDay: string | null) {
  return dayNumber ? `第${dayNumber}天` : eventDay ?? '日期待定';
}

export const teamTemplateLabel = (revision: number) => `团队共享模板（修订 ${revision}）`;
export const liveMapLabel = (dayLabel: string, revision: number, otherTemplateName?: string) =>
  otherTemplateName ? `${dayLabel}现场生效中：「${otherTemplateName}」（修订 ${revision}）` : `${dayLabel}现场生效中（修订 ${revision}）`;
export const activityDraftLabel = (dayLabel: string, revision: number) => `${dayLabel}活动草稿（修订 ${revision}）`;

/** Editor top-bar action: save first when needed, then apply (no live map) or update (live map exists). */
export function activityApplyActionLabel(hasLiveMap: boolean, needsSave: boolean) {
  return `${needsSave ? '保存并' : ''}${hasLiveMap ? '更新本活动地图' : '套用到本活动'}`;
}

export function confirmApplyLabel(replacing: boolean) {
  return replacing ? '确认更新活动地图' : '确认套用';
}

/**
 * Confirmation gate for applying a template. Replacing a live map is only
 * allowed after a successful replacement preview with zero blocked booths.
 */
export function replacementConfirmState(replacing: boolean, preview: MapReplacementPreview | undefined): { allowed: boolean; conflicts: readonly string[] } {
  if (!replacing) return { allowed: true, conflicts: [] };
  if (!preview) return { allowed: false, conflicts: [] };
  return { allowed: preview.blocked.length === 0, conflicts: preview.blocked };
}

export const replacementCheckKey = (template: Pick<CloudMapDraft, 'id' | 'revision'>, mapId: string) => `${template.id}:${template.revision}@${mapId}`;
