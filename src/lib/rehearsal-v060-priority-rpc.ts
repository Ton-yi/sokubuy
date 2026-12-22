import {
  clonePriorityDisplayTiers,
  DEFAULT_PRIORITY_DISPLAY_STYLE,
  findDuplicatePriorityTierLabels,
  isEventPriorityMode,
  isPriorityDisplayPreset,
  isValidPriorityDisplayTiers,
  MAX_TEAM_PRIORITY_DISPLAY_STYLES,
  validatePriorityDisplayStyleName,
  type EventPriorityMode,
  type PriorityDisplayTiers,
  type ResolvedPriorityDisplayStyle,
  type TeamPriorityDisplayStyle,
} from '../domain/priority.ts';
import type { RehearsalDatasetMeta, RehearsalPersistedState } from './rehearsal-field-dataset.ts';

type RpcError = { code: string; message: string };
type QueryResult<T = unknown> = { data: T; error: RpcError | null };

export type RehearsalPriorityRpcContext = {
  meta: Pick<RehearsalDatasetMeta, 'teamId' | 'eventId'>;
  state: RehearsalPersistedState;
  clone: <T>(value: T) => T;
  generateUuid: () => string;
  bumpFieldData: (commandType: string) => void;
  persist: () => boolean;
};

export function resolveRehearsalPriorityDisplayStyle(state: RehearsalPersistedState): ResolvedPriorityDisplayStyle {
  const stored = state.priorityDisplayStyle;
  if (!stored || !isPriorityDisplayPreset(stored.preset)) {
    return DEFAULT_PRIORITY_DISPLAY_STYLE;
  }
  if (stored.preset === 'custom') {
    const style = (state.teamPriorityDisplayStyles ?? []).find(
      item => item.id.toLowerCase() === (stored.styleId ?? '').toLowerCase(),
    );
    if (!style || !isValidPriorityDisplayTiers(style.tiers)) {
      return DEFAULT_PRIORITY_DISPLAY_STYLE;
    }
    return {
      preset: 'custom',
      styleId: style.id,
      styleName: style.name,
      tiers: clonePriorityDisplayTiers(style.tiers),
    };
  }
  return { preset: stored.preset, styleId: null, styleName: null, tiers: null };
}

export function handleRehearsalPriorityRpc(
  name: string,
  args: Record<string, unknown>,
  ctx: RehearsalPriorityRpcContext,
): QueryResult | null {
  const { meta, state, clone, generateUuid, bumpFieldData, persist } = ctx;

  if (name === 'update_event_priority_mode') {
    if (args.p_team_id !== meta.teamId || args.p_event_id !== meta.eventId) {
      return { data: null, error: { code: '42501', message: 'Only activity managers can update priority mode.' } };
    }
    const mode = args.p_priority_mode;
    if (!isEventPriorityMode(mode)) {
      return { data: null, error: { code: '22023', message: 'Invalid event priority mode.' } };
    }
    const initOpId = typeof args.p_init_operation_id === 'string' && args.p_init_operation_id ? args.p_init_operation_id : null;
    const initOpKey = initOpId ? `priority_mode_init:${initOpId}` : '';
    if (initOpKey && Object.hasOwn(state.appliedOps, initOpKey)) {
      return { data: clone(state.appliedOps[initOpKey]), error: null };
    }
    state.priorityMode = mode as EventPriorityMode;
    bumpFieldData('update_event_priority_mode');
    const response = {
      teamId: meta.teamId,
      eventId: meta.eventId,
      priorityMode: state.priorityMode,
      revision: String(state.revision),
    };
    if (initOpKey) state.appliedOps[initOpKey] = clone(response);
    persist();
    return { data: response, error: null };
  }

  if (name === 'list_team_priority_display_styles') {
    if (args.p_team_id !== meta.teamId) {
      return { data: null, error: { code: '42501', message: 'Team priority styles are unavailable.' } };
    }
    const styles = [...(state.teamPriorityDisplayStyles ?? [])].sort(
      (a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
    return {
      data: {
        teamId: meta.teamId,
        canManage: true,
        styles: clone(styles),
      },
      error: null,
    };
  }

  if (name === 'upsert_team_priority_display_style') {
    if (args.p_team_id !== meta.teamId) {
      return { data: null, error: { code: '42501', message: 'Only team owners and admins can manage priority styles.' } };
    }
    const nameCheck = validatePriorityDisplayStyleName(typeof args.p_name === 'string' ? args.p_name : '');
    const rawTiers = args.p_tiers;
    if (!nameCheck.ok || !isValidPriorityDisplayTiers(rawTiers) || findDuplicatePriorityTierLabels(rawTiers).length > 0) {
      return { data: null, error: { code: '22023', message: 'Invalid priority style name or tier configuration.' } };
    }
    const styleId = typeof args.p_style_id === 'string' && args.p_style_id ? args.p_style_id : null;
    const expectedRevision = typeof args.p_expected_revision === 'number' ? args.p_expected_revision : null;
    const list = (state.teamPriorityDisplayStyles ??= []);
    const now = new Date().toISOString();

    if (styleId) {
      const idx = list.findIndex(item => item.id.toLowerCase() === styleId.toLowerCase());
      if (idx < 0) {
        return { data: null, error: { code: '22023', message: 'Priority style not found.' } };
      }
      const existing = list[idx]!;
      if (expectedRevision !== null && existing.revision !== expectedRevision) {
        return { data: null, error: { code: 'PT409', message: 'Priority style changed. Refresh before saving.' } };
      }
      const updated: TeamPriorityDisplayStyle = {
        ...existing,
        name: nameCheck.value,
        tiers: clonePriorityDisplayTiers(rawTiers as PriorityDisplayTiers),
        revision: existing.revision + 1,
        updatedAt: now,
      };
      list[idx] = updated;
      if (state.priorityDisplayStyle?.preset === 'custom' && state.priorityDisplayStyle.styleId?.toLowerCase() === updated.id.toLowerCase()) {
        state.priorityDisplayStyle = {
          preset: 'custom',
          styleId: updated.id,
          styleName: updated.name,
          tiers: clonePriorityDisplayTiers(updated.tiers),
        };
        bumpFieldData('upsert_team_priority_display_style');
      }
      persist();
      return { data: clone(updated), error: null };
    }

    if (list.length >= MAX_TEAM_PRIORITY_DISPLAY_STYLES) {
      return { data: null, error: { code: '23514', message: `A team can have at most ${MAX_TEAM_PRIORITY_DISPLAY_STYLES} priority styles.` } };
    }
    const nextOrder = list.reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1;
    const created: TeamPriorityDisplayStyle = {
      id: generateUuid(),
      teamId: meta.teamId,
      name: nameCheck.value,
      tiers: clonePriorityDisplayTiers(rawTiers as PriorityDisplayTiers),
      sortOrder: nextOrder,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
    list.push(created);
    persist();
    return { data: clone(created), error: null };
  }

  if (name === 'delete_team_priority_display_style') {
    if (args.p_team_id !== meta.teamId) {
      return { data: null, error: { code: '42501', message: 'Only team owners and admins can delete priority styles.' } };
    }
    const styleId = typeof args.p_style_id === 'string' ? args.p_style_id : '';
    const list = state.teamPriorityDisplayStyles ?? [];
    const idx = list.findIndex(item => item.id.toLowerCase() === styleId.toLowerCase());
    if (idx < 0) {
      return { data: null, error: { code: '22023', message: 'Priority style not found.' } };
    }
    const removed = list[idx]!;
    list.splice(idx, 1);
    let resetEventCount = 0;
    if (
      state.priorityDisplayStyle?.preset === 'custom'
      && state.priorityDisplayStyle.styleId?.toLowerCase() === removed.id.toLowerCase()
    ) {
      state.priorityDisplayStyle = { ...DEFAULT_PRIORITY_DISPLAY_STYLE };
      resetEventCount = 1;
      bumpFieldData('delete_team_priority_display_style');
    }
    persist();
    return { data: { deletedId: removed.id, resetEventCount }, error: null };
  }

  if (name === 'update_event_priority_display_style') {
    if (args.p_team_id !== meta.teamId || args.p_event_id !== meta.eventId) {
      return { data: null, error: { code: '42501', message: 'Only activity managers can update event priority display style.' } };
    }
    const preset = args.p_preset;
    const styleId = typeof args.p_style_id === 'string' && args.p_style_id ? args.p_style_id : null;
    if (!isPriorityDisplayPreset(preset)) {
      return { data: null, error: { code: '22023', message: 'Invalid priority display preset.' } };
    }
    if (preset === 'custom') {
      const style = (state.teamPriorityDisplayStyles ?? []).find(
        item => item.id.toLowerCase() === (styleId ?? '').toLowerCase(),
      );
      if (!style) {
        return { data: null, error: { code: '22023', message: 'Selected custom priority display style does not exist.' } };
      }
      state.priorityDisplayStyle = {
        preset: 'custom',
        styleId: style.id,
        styleName: style.name,
        tiers: clonePriorityDisplayTiers(style.tiers),
      };
    } else {
      if (styleId !== null) {
        return { data: null, error: { code: '22023', message: 'Built-in presets cannot bind a custom style ID.' } };
      }
      state.priorityDisplayStyle = { preset, styleId: null, styleName: null, tiers: null };
    }
    bumpFieldData('update_event_priority_display_style');
    persist();
    return {
      data: {
        teamId: meta.teamId,
        eventId: meta.eventId,
        priorityDisplayStyle: clone(resolveRehearsalPriorityDisplayStyle(state)),
      },
      error: null,
    };
  }

  return null;
}
