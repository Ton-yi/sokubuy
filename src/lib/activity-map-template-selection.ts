import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { decodeCloudMapDraftRow, validateCloudMapScope, type CloudMapDraft, type CloudMapScope } from './cloud-map-drafts.ts';
import { readCloudRows } from './cloud-rows.ts';
import { fieldTokyoTimestamp } from './field-deferrals.ts';
import { decodeEventMapConfigurationRow, type EventMapHallConfiguration } from './map-management.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type AppliedActivityMapTemplate = {
  eventDay: string | null;
  template: CloudMapDraft;
  published: boolean;
};

type AppliedTemplateRow = { event_day: string | null; hall_id: string; published: boolean; template: unknown };

export type ActivityTemplateRemovalDraft = { hallId: string; eventDay: string | null; draftId: string; configurationRevision: number };
type RemoveAppliedTemplateInput = { templateId: string; expectedDrafts: readonly ActivityTemplateRemovalDraft[]; operationId: string };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const isEventDay = (day: string | null) => day === null || typeof day === 'string' && Number.isFinite(fieldTokyoTimestamp(day, '12:00'));

export async function removeAppliedActivityMapTemplate(client: SupabaseClient, scope: CloudMapScope, input: RemoveAppliedTemplateInput, signal?: AbortSignal):
  Promise<{ templateId: string; configurations: EventMapHallConfiguration[] }> {
  const selected = { ...scope }, snapshot = structuredClone(input);
  validateCloudMapScope(selected);
  if (!selected.eventId || !uuid.test(snapshot.templateId) || !uuid.test(snapshot.operationId) || snapshot.expectedDrafts.some(draft =>
    !uuid.test(draft.hallId) || !uuid.test(draft.draftId) || !isEventDay(draft.eventDay) || !Number.isSafeInteger(draft.configurationRevision) || draft.configurationRevision < 1)) {
    throw new Error('请核对活动和待移除的地图模板。');
  }
  const expected = new Map(snapshot.expectedDrafts.map(draft => [`${draft.hallId}:${draft.eventDay ?? ''}`, draft.configurationRevision + 1]));
  if (expected.size !== snapshot.expectedDrafts.length) throw new Error('待移除的活动地图草稿重复。');

  const bearer = await mapRequestBearer(client, selected.userId, signal);
  const request = client.rpc('remove_applied_activity_map_template', { p_team_id: selected.teamId, p_event_id: selected.eventId,
    p_template_id: snapshot.templateId, p_expected_drafts: snapshot.expectedDrafts, p_operation_id: snapshot.operationId }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await mapRequestBearer(client, selected.userId, signal);
  if (error?.code === '23505') throw new Error('此模板仍用于本活动的地图，请先更换对应地图。');
  if (isConflictCode(error?.code)) throw new Error('活动地图草稿已更新，请重新读取后移除模板。');
  if (error?.code === '42501') throw new Error('当前账号无权从此活动移除地图模板。');
  if (error) throw new Error('活动模板移除结果尚未确认，请重试。');
  const resultError = '活动模板移除结果无法核对，请重新读取。';
  if (!data || data.templateId !== snapshot.templateId || !Array.isArray(data.configurations)) throw new Error(resultError);
  const configurations = data.configurations.map((row: unknown) => decodeEventMapConfigurationRow(row, selected));
  for (const row of configurations) {
    const key = `${row.hall.id}:${row.eventDay ?? ''}`;
    if (row.draft || row.source || row.publishedMapId || expected.get(key) !== row.configurationRevision) throw new Error(resultError);
    expected.delete(key);
  }
  if (expected.size) throw new Error(resultError);
  return { templateId: snapshot.templateId, configurations };
}

class MissingAppliedSummaryRpcError extends Error {}

function decodeAppliedTemplateRows(rows: readonly AppliedTemplateRow[], selected: CloudMapScope & { eventId: string }, summaryOnly: boolean, errorMessage: string): AppliedActivityMapTemplate[] {
  const seen = new Set<string>();
  const expectedEventId = selected.eventId.toLowerCase();
  return rows.map(row => {
    if (!row || !isEventDay(row.event_day) ||
      typeof row.hall_id !== 'string' || typeof row.published !== 'boolean') throw new Error(errorMessage);
    const key = `${row.event_day ?? ''}:${row.hall_id}`;
    const rawTemplate = row.template && typeof row.template === 'object' ? row.template as { event_id?: unknown } : null;
    let templateScope: CloudMapScope;
    if (rawTemplate?.event_id === expectedEventId) {
      templateScope = selected;
    } else if (rawTemplate?.event_id === null) {
      templateScope = { ...selected, eventId: null };
    } else {
      throw new Error(errorMessage);
    }
    const template = decodeCloudMapDraftRow(row.template, templateScope, summaryOnly);
    if (seen.has(key) || template.hallId !== row.hall_id) throw new Error(errorMessage);
    seen.add(key);
    return { eventDay: row.event_day, template, published: row.published };
  });
}

export async function loadAppliedActivityMapTemplates(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<AppliedActivityMapTemplate[]> {
  const selected = { ...scope };
  validateCloudMapScope(selected);
  if (!selected.eventId) throw new Error('请先选择活动。');
  const eventSelected = { ...selected, eventId: selected.eventId };
  const errorMessage = '活动已套用模板暂时无法读取，请重试。';
  const bearer = await mapRequestBearer(client, selected.userId, signal);
  const rows = await readCloudRows<AppliedTemplateRow>(async (from, to) => {
    await mapRequestBearer(client, selected.userId, signal);
    const request = client.rpc('list_applied_activity_map_templates', { p_team_id: selected.teamId, p_event_id: selected.eventId }, { count: 'exact' })
      .setHeader('Authorization', bearer).order('event_day').order('hall_id').range(from, to);
    const result = await (signal ? request.abortSignal(signal) : request);
    await mapRequestBearer(client, selected.userId, signal);
    return result;
  }, errorMessage);
  return decodeAppliedTemplateRows(rows, eventSelected, false, errorMessage);
}

export async function loadAppliedActivityMapTemplateSummaries(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<AppliedActivityMapTemplate[]> {
  const selected = { ...scope };
  validateCloudMapScope(selected);
  if (!selected.eventId) throw new Error('请先选择活动。');
  const eventSelected = { ...selected, eventId: selected.eventId };
  const errorMessage = '活动已套用模板暂时无法读取，请重试。';
  const bearer = await mapRequestBearer(client, selected.userId, signal);
  try {
    const rows = await readCloudRows<AppliedTemplateRow>(async (from, to) => {
      await mapRequestBearer(client, selected.userId, signal);
      const request = client.rpc('list_applied_activity_map_template_summaries', { p_team_id: selected.teamId, p_event_id: selected.eventId }, { count: 'exact' })
        .setHeader('Authorization', bearer).order('event_day').order('hall_id').range(from, to);
      const result = await (signal ? request.abortSignal(signal) : request);
      await mapRequestBearer(client, selected.userId, signal);
      if (result.error?.code === 'PGRST202' || result.error?.code === '42883') {
        throw new MissingAppliedSummaryRpcError();
      }
      return result;
    }, errorMessage);
    return decodeAppliedTemplateRows(rows, eventSelected, true, errorMessage);
  } catch (cause) {
    if (cause instanceof MissingAppliedSummaryRpcError) return loadAppliedActivityMapTemplates(client, selected, signal);
    throw cause;
  }
}

export function updateAppliedActivityMapTemplates(templates: readonly AppliedActivityMapTemplate[], hallId: string,
  eventDay: string | null, next?: AppliedActivityMapTemplate): AppliedActivityMapTemplate[] {
  const otherUses = templates.filter(use => use.template.hallId !== hallId || use.eventDay !== eventDay);
  return next ? [...otherUses, next] : otherUses;
}

export function groupAppliedActivityMapTemplates(templates: readonly AppliedActivityMapTemplate[], hallId: string, currentDay: string | null) {
  const groups = new Map<string, AppliedActivityMapTemplate[]>();
  for (const use of templates) {
    if (use.template.hallId !== hallId) continue;
    const existing = groups.get(use.template.id);
    if (existing) existing.push(use);
    else groups.set(use.template.id, [use]);
  }
  return [...groups.values()].map(uses => {
    uses.sort((a, b) => (a.eventDay ?? '').localeCompare(b.eventDay ?? ''));
    const shown = uses.find(use => use.eventDay === currentDay) ?? uses[uses.length - 1];
    return { template: shown.template, uses };
  }).sort((a, b) => a.template.file.name.localeCompare(b.template.file.name) || a.template.id.localeCompare(b.template.id));
}
