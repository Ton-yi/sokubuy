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

/** The newest synced team template for an applied snapshot in the same hall, only when it is a later revision. */
export function newerTeamTemplate(
  applied: Pick<CloudMapDraft, 'id' | 'revision' | 'hallId'>,
  teamTemplates: readonly TeamTemplate[],
): CloudMapDraft | undefined {
  if (!applied.hallId) return undefined;
  const latest = teamTemplates.find(template =>
    template.id === applied.id && !isLocalOnly(template) && template.hallId === applied.hallId);
  return latest && latest.revision > applied.revision ? latest : undefined;
}

export function appliedUseOnDay(uses: readonly AppliedActivityMapTemplate[], day: string | null) {
  return uses.find(use => use.eventDay === day);
}

export function eventDayLabel(dayNumber: number | undefined, eventDay: string | null) {
  return dayNumber ? `第${dayNumber}天` : eventDay ?? '日期待定';
}

export const teamTemplateLabel = (revision: number) => `团队模板库（修订 ${revision}）`;
export const activityIndependentTemplateLabel = (revision: number) => `活动独立模板（修订 ${revision}）`;
export const activityUnsyncedEditLabel = (publishedRevision: number, draftRevision: number) =>
  `活动模板有未同步修改（现场修订 ${publishedRevision} → 修订 ${draftRevision}）`;
export const liveMapLabel = (dayLabel: string, revision: number, otherTemplateName?: string) =>
  otherTemplateName ? `${dayLabel}现场生效中：「${otherTemplateName}」（修订 ${revision}）` : `${dayLabel}现场生效中（修订 ${revision}）`;
export const activityDraftLabel = (dayLabel: string, revision: number) => `${dayLabel}活动独立模板（修订 ${revision}）`;

/** Action button text on team template cards inside an activity (Copy & Detach semantics). */
export function activityCopyApplyLabel(replacing: boolean) {
  return replacing ? '复制并替换活动地图' : '复制并套用';
}

/** Confirmation CTA when copying a team template into an activity. */
export function confirmCopyApplyLabel(replacing: boolean) {
  return replacing ? '确认复制并替换活动地图' : '确认复制并套用';
}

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

export type EditorApplyStartInput = {
  eventId?: string;
  canApplyActivity: boolean;
  mode: 'template' | 'activity';
  hasEdit: boolean;
  hasCurrentHall: boolean;
  hasDrafts: boolean;
  cellCount: number;
  fileValidationError: string;
  busy: boolean;
  syncing: boolean;
  editingCell: boolean;
  entryDisabled: boolean;
  activityLoading: boolean;
  applyNeedsSave: boolean;
  canSaveForApply: boolean;
  hallHasAppliedMap: boolean;
  activityDraftMatchesHall: boolean;
};

/**
 * Whether the map editor's top-bar apply/update CTA is enabled.
 * Allows dirty edits (auto-saves first) and allows both team-library copies and
 * decoupled independent activity templates to update a live map on the matching hall.
 */
export function canStartEditorActivityApply(input: EditorApplyStartInput): boolean {
  return Boolean(
    input.eventId && input.canApplyActivity && input.hasEdit && input.hasCurrentHall && input.hasDrafts &&
    input.cellCount > 0 && !input.fileValidationError && !input.busy && !input.syncing && !input.editingCell &&
    !input.entryDisabled && !input.activityLoading && (!input.applyNeedsSave || input.canSaveForApply) &&
    (input.mode === 'template' || input.activityDraftMatchesHall),
  );
}
