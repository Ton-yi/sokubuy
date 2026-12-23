import type { EventPriorityMode } from '../../domain/priority.ts';
import type { EventMapRow } from '../../lib/event-maps.ts';
import type { FieldBoothTodo } from '../../lib/field-booth-todos.ts';
import type { FieldRouteStop } from '../../lib/field-route.ts';
import type { FieldRouteArrowStyle } from '../../lib/field-route-arrow-style.ts';
import type { FieldRouteDraft } from '../../lib/field-route-library.ts';
import type { FieldTaskLocationScope } from '../../lib/field-task-location.ts';
import FieldRouteEditor from '../FieldRouteEditor.tsx';
import type { useFieldRouteLiveCollab } from './useFieldRouteLiveCollab.ts';

export interface FieldRouteDraftPanelProps {
  draft: FieldRouteDraft;
  maps: readonly EventMapRow[];
  groups: readonly FieldBoothTodo[];
  scope: FieldTaskLocationScope;
  priorityMode: EventPriorityMode;
  resolveBooth: (code: string) => FieldRouteStop | undefined;
  searchTarget: HTMLElement | null;
  footerTarget: HTMLElement | null;
  boothCoords: ReadonlyMap<string, { x: number; y: number }>;
  mapAspectRatio: number;
  routeCollab: ReturnType<typeof useFieldRouteLiveCollab>;
  originalVisibility: 'shared' | 'private';
  canManageVisibility: boolean;
  canDelete: boolean;
  saving: boolean;
  personalDefaultStyle: FieldRouteArrowStyle;
  error?: string;
  onUpdateDraft: (update: (current: FieldRouteDraft) => FieldRouteDraft) => void;
  onChangeHall: (mapId: string) => void;
  onAddStop: (stop: FieldRouteStop) => void;
  onOpenBooth: (stop: FieldRouteStop, target: HTMLElement) => void;
  onSave: () => void;
  onCancel: () => void;
  onPreview: () => void;
  onStyleChange: (patch: Partial<FieldRouteArrowStyle>, continuous?: boolean) => void;
  onLoadPersonalDefault: () => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
}

export function FieldRouteDraftPanel({
  draft, maps, groups, scope, priorityMode, resolveBooth, searchTarget, footerTarget,
  boothCoords, mapAspectRatio, routeCollab, originalVisibility, canManageVisibility, canDelete,
  saving, personalDefaultStyle, error, onUpdateDraft, onChangeHall, onAddStop, onOpenBooth,
  onSave, onCancel, onPreview, onStyleChange, onLoadPersonalDefault, onDuplicate, onDelete,
}: FieldRouteDraftPanelProps) {
  const collabActive = Boolean(
    routeCollab.remotePreview
      && routeCollab.remotePreview.routeId === draft.id
      && routeCollab.remotePreview.mapId === draft.mapId,
  );
  return (
    <FieldRouteEditor
      draft={draft}
      maps={maps}
      groups={groups}
      scope={scope}
      priorityMode={priorityMode}
      resolveBooth={resolveBooth}
      searchTarget={searchTarget}
      footerTarget={footerTarget}
      boothCoords={boothCoords}
      mapAspectRatio={mapAspectRatio}
      collabActive={collabActive}
      collabPulsing={routeCollab.remotePreview?.pulsing}
      collabSenderName={routeCollab.remotePreview?.senderName}
      onDismissCollab={routeCollab.dismissRemotePreview}
      onName={name => onUpdateDraft(current => ({ ...current, name }))}
      onMapChange={nextMapId => {
        if (nextMapId !== draft.mapId) routeCollab.publishClear(draft.mapId);
        onChangeHall(nextMapId);
      }}
      onAdd={stop => {
        onAddStop(stop);
        if (draft.mapId === stop.mapId && !draft.stops.some(item => item.boothId === stop.boothId) && draft.stops.length < 500) {
          routeCollab.publishOrder(draft.mapId, [...draft.stops, stop]);
        }
      }}
      onRemove={ids => {
        const nextStops = draft.stops.filter(stop => !ids.includes(stop.boothId));
        onUpdateDraft(current => ({ ...current, stops: current.stops.filter(stop => !ids.includes(stop.boothId)) }));
        routeCollab.publishOrder(draft.mapId, nextStops);
      }}
      onOrder={stops => {
        onUpdateDraft(current => ({ ...current, stops }));
        routeCollab.publishOrder(draft.mapId, stops);
      }}
      onOpenBooth={onOpenBooth}
      onSave={onSave}
      onCancel={() => {
        if (saving) return;
        routeCollab.publishClear(draft.mapId);
        onCancel();
      }}
      onPreview={onPreview}
      originalVisibility={originalVisibility}
      canManageVisibility={canManageVisibility}
      canDelete={canDelete}
      saving={saving}
      personalDefaultStyle={personalDefaultStyle}
      onVisibilityChange={visibility => onUpdateDraft(current => ({ ...current, visibility }))}
      onStyleChange={onStyleChange}
      onLoadPersonalDefault={onLoadPersonalDefault}
      onTogglePersonalStyle={usePersonalStyle => onUpdateDraft(current => ({ ...current, usePersonalStyle }))}
      onDuplicate={onDuplicate}
      onDelete={onDelete}
      error={error}
    />
  );
}
