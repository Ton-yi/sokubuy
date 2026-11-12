import type { SupabaseClient } from '@supabase/supabase-js';
import { decodeCloudMapDraftRow, validateCloudMapScope, type CloudMapDraft, type CloudMapScope } from './cloud-map-drafts.ts';
import { readCloudRows } from './cloud-rows.ts';
import { fieldTokyoTimestamp } from './field-deferrals.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type AppliedActivityMapTemplate = {
  eventDay: string | null;
  template: CloudMapDraft;
  published: boolean;
};

type AppliedTemplateRow = { event_day: string | null; hall_id: string; published: boolean; template: unknown };

export async function loadAppliedActivityMapTemplates(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<AppliedActivityMapTemplate[]> {
  const selected = { ...scope };
  validateCloudMapScope(selected);
  if (!selected.eventId) throw new Error('请先选择活动。');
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

  const seen = new Set<string>();
  return rows.map(row => {
    if (!row || (row.event_day !== null && (typeof row.event_day !== 'string' || !Number.isFinite(fieldTokyoTimestamp(row.event_day, '12:00')))) ||
      typeof row.hall_id !== 'string' || typeof row.published !== 'boolean') throw new Error(errorMessage);
    const key = `${row.event_day ?? ''}:${row.hall_id}`;
    const template = decodeCloudMapDraftRow(row.template, { ...selected, eventId: null });
    if (seen.has(key) || template.hallId !== row.hall_id) throw new Error(errorMessage);
    seen.add(key);
    return { eventDay: row.event_day, template, published: row.published };
  });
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
