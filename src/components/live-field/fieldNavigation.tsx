import type { FieldDeferralKind } from '../../lib/field-deferrals.ts';
import { useEffect, useRef } from 'react';
import { resolveVisibleFieldTab, type FieldTab } from '../../lib/field-preferences.ts';
import { fieldBoothTodoKey } from '../../lib/field-booth-todos.ts';
import { operationId } from '../../lib/id.ts';
import { type Sheet, type SheetEntry, isDetailSheet, landscape } from './fieldPageShared.tsx';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useFieldSessionState, useFieldMapChatState, useFieldViewportState } from './fieldPageState.tsx';
import type { useFieldDataRefresh } from './fieldDataRefresh.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'props' | 'updates'> & {
  session: ReturnType<typeof useFieldSessionState>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  viewportState: ReturnType<typeof useFieldViewportState>;
  sync: ReturnType<typeof useFieldDataRefresh>;
  navigationEffects: ReturnType<typeof useFieldNavigationEffects>;
};

export function useFieldNavigationEffects(
  model: Pick<FieldPageModels, 'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'sync'>,
  openSheet: (value: Sheet, target?: HTMLElement | SVGElement) => void,
  endSelection: () => void,
) {
  const { location, maps, onMapChange } = model.props;
  const {
    preferences, fieldNavPreference, setDeferred, setTab, setDayWithoutMap, mapId, tab, setOpenTaskSwipe,
  } = model.session;
  const {
    routeVisitState, loadingRoute, setReminderRoom, setReminderTask, setMapChromeHidden, setEventMenuOpen,
    setMapSearch, setMapQuery, mapSearch,
  } = model.mapChat;
  const { setChromeHidden, scrolledReminder, mainViewport, openedLink } = model.viewportState;
  const { tasksById, selectedDay } = model.updates;
  const { inDeferred, focusedReminder, deferralRows, reminderOnly, eventAllDeferrals } = model.sync;
  const switchedReminderDay = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!preferences.rotate) return;
    let previous = landscape();
    const orientation = screen.orientation;
    const media = window.matchMedia('(orientation: landscape)');
    function rotated() {
      const next = landscape();
      if (previous === next) return;
      previous = next;
      if (routeVisitState || loadingRoute || document.querySelector('dialog.field-image-viewer[open], [data-field-sheet-subpanel]')) return;
      const target: FieldTab = next ? 'map' : 'tasks';
      // Rotation never opens a tab the member hid from the bottom navigation.
      if (!fieldNavPreference.current.some(row => row.tab === target && row.visible)) return;
      setChromeHidden(false);
      setTab(target);
    }
    orientation?.addEventListener('change', rotated);
    window.addEventListener('orientationchange', rotated);
    media.addEventListener('change', rotated);
    return () => {
      orientation?.removeEventListener('change', rotated);
      window.removeEventListener('orientationchange', rotated);
      media.removeEventListener('change', rotated);
    };
  }, [preferences.rotate, routeVisitState, loadingRoute]);

  // Compare destinations rather than counting mounts. Strict Mode replays the first effect.
  const previousLocation = useRef(location);
  useEffect(() => {
    const previous = previousLocation.current;
    previousLocation.current = location;
    if (previous.mapId !== mapId || previous.view !== location.view || previous.taskId !== location.taskId
      || previous.chatRoomId !== location.chatRoomId || previous.deferralKind !== location.deferralKind) {
      setDayWithoutMap(undefined);
    }
    setReminderRoom(undefined);
    setReminderTask(undefined);
    setChromeHidden(false);
    if (location.view === 'chat') setTab('chat');
    if (location.view === 'deferred') {
      setTab('tasks');
      if (preferences.deferral.enabled) setDeferred(location.deferralKind ?? 'general');
    }
  }, [mapId, location.view, location.taskId, location.chatRoomId, location.deferralKind, preferences.deferral.enabled]);

  useEffect(() => {
    if (!preferences.deferral.enabled) setDeferred(false);
  }, [preferences.deferral.enabled, setDeferred]);

  // When the member hides the tab now on screen, move to the first tab still shown.
  // Links and reminders may still open a hidden tab; only a settings change triggers this.
  const visibleNavKey = preferences.nav.filter(row => row.visible).map(row => row.tab).join(',');
  const previousVisibleNavKey = useRef(visibleNavKey);
  useEffect(() => {
    if (previousVisibleNavKey.current === visibleNavKey) return;
    previousVisibleNavKey.current = visibleNavKey;
    const shown = fieldNavPreference.current;
    if (shown.some(row => row.tab === tab && row.visible)) return;
    const next = resolveVisibleFieldTab(shown, tab);
    if (next === tab) return;
    setChromeHidden(false);
    setMapChromeHidden(false);
    setEventMenuOpen(false);
    setTab(next);
  }, [visibleNavKey, tab]);

  useEffect(() => {
    if (!inDeferred || !focusedReminder) {
      scrolledReminder.current = undefined;
      switchedReminderDay.current = undefined;
      return;
    }
    if (scrolledReminder.current === focusedReminder) return;
    const member = tasksById.get(focusedReminder);
    if (member && deferralRows.has(member.taskId)) {
      scrolledReminder.current = focusedReminder;
      openSheet({ kind: 'booth', groupId: fieldBoothTodoKey(member), code: member.boothCode, showDeferral: true });
      return;
    }
    if (reminderOnly.some(row => row.taskId === focusedReminder)) {
      const target = mainViewport.current?.querySelector(`[data-field-reminder="${CSS.escape(focusedReminder)}"]`);
      if (!target) return;
      target.scrollIntoView({ block: 'nearest' });
      // Subsequent reminder refreshes must not pull the reader back while scrolling.
      scrolledReminder.current = focusedReminder;
      return;
    }
    // Cross-day push/banner jump: switch to the reminder's own day so day-isolated deferral lists can locate it.
    if (switchedReminderDay.current === focusedReminder) return;
    const reminderRow = eventAllDeferrals.get(focusedReminder);
    const targetDay = member?.eventDay
      ?? (member?.eventMapId ? maps.find(map => map.id === member.eventMapId)?.event_day ?? null : undefined)
      ?? reminderRow?.eventDay;
    if (targetDay === undefined || targetDay === selectedDay) return;
    switchedReminderDay.current = focusedReminder;
    const targetMap = (member?.eventMapId ? maps.find(map => map.id === member.eventMapId) : undefined)
      ?? maps.find(map => (map.event_day ?? null) === targetDay);
    if (targetMap) {
      setDayWithoutMap(undefined);
      if (targetMap.id !== mapId) onMapChange(targetMap.id);
    } else if (targetDay) {
      setDayWithoutMap(targetDay);
    }
  }, [inDeferred, focusedReminder, reminderOnly, deferralRows, tasksById, eventAllDeferrals, maps, mapId, selectedDay, onMapChange]);

  useEffect(() => {
    const id = location.taskId;
    const link = id && id + ':' + (location.taskReferenceKind ?? 'task');
    const row = id && tasksById.get(id);
    if (!id || !link || !row || location.view === 'deferred' || openedLink.current === link) return;
    openedLink.current = link;
    openSheet(location.taskReferenceKind === 'booth'
      ? { kind: 'booth', code: row.boothCode, groupId: fieldBoothTodoKey(row) } : { kind: 'task', id, intent: 'detail' });
  }, [location.taskId, location.taskReferenceKind, location.view, tasksById]);

  function closeMapSearch() {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.hasAttribute('data-field-map-query')) focused.blur();
    setMapSearch(false);
    setMapQuery('');
    setOpenTaskSwipe(undefined);
    endSelection();
  }

  function toggleMapChrome() {
    if (mapSearch) closeMapSearch();
    setEventMenuOpen(false);
    setMapChromeHidden(previous => !previous);
  }
  return {
    closeMapSearch, toggleMapChrome,
  };
}

export function createSheetNavigation(
  model: Pick<FieldPageModels, 'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'navigationEffects'>,
  routeOwnsDetail: (value?: Sheet) => boolean,
) {
  const { onMapChange } = model.props;
  const {
    setTab, setDeferred, setSelected, setDayWithoutMap, mapId, dayWithoutMap, preferences, tab, setWriteError,
    setSheetStack, sheet, visibleSheet,
  } = model.session;
  const {
    routeVisitState, setRouteVisit, setActiveBooth, setMapChromeHidden, setEventMenuOpen, setFocusedTodoBooth,
    setFocusedComparisonBooth, setLoadingRoute, routeDraftState, setRouteDraft, setNotice, mapSearch,
  } = model.mapChat;
  const { setChromeHidden, mainViewport, write, batchWriting, scrolledReminder } = model.viewportState;
  const { mapsById, orderedMaps } = model.updates;
  const { closeMapSearch } = model.navigationEffects;

  function chooseTab(next: FieldTab) {
    if (next === 'tasks' && routeVisitState?.mode === 'practice') {
      setRouteVisit(undefined);
      setActiveBooth(undefined);
    }
    setChromeHidden(false);
    setMapChromeHidden(false);
    setEventMenuOpen(false);
    setTab(next);
    setSelected(null);
    setFocusedTodoBooth(undefined);
    setFocusedComparisonBooth(undefined);
    closeMapSearch();
    mainViewport.current?.scrollTo({ top: 0 });
  }

  function selectFieldMap(id: string) {
    if (write.current || batchWriting.current || !mapsById.has(id)) return;
    setLoadingRoute(undefined);
    if (routeVisitState?.route.mapId !== id) setRouteVisit(undefined);
    if (routeDraftState && routeDraftState.mapId !== id) setRouteDraft(undefined);
    setDayWithoutMap(undefined);
    setActiveBooth(undefined);
    setFocusedTodoBooth(undefined);
    setFocusedComparisonBooth(undefined);
    closeMapSearch();
    if (id !== mapId) onMapChange(id);
  }

  function selectNextFieldMap() {
    if (write.current || batchWriting.current || !orderedMaps.length) return;
    const currentIndex = dayWithoutMap ? -1 : orderedMaps.findIndex(map => map.id === mapId);
    const next = orderedMaps[(currentIndex + 1) % orderedMaps.length];
    chooseTab('map');
    selectFieldMap(next.id);
  }

  function showDeferred(toggle = false, kind: FieldDeferralKind = 'general') {
    if (!preferences.deferral.enabled || routeDraftState) return;
    scrolledReminder.current = undefined;
    setChromeHidden(false);
    setTab('tasks');
    setDeferred(value => toggle && tab === 'tasks' && value === kind ? false : kind);
    setSelected(null);
    setFocusedTodoBooth(undefined);
    closeMapSearch();
    setNotice(undefined);
    mainViewport.current?.scrollTo({ top: 0 });
  }

  function openSheet(value: Sheet, target?: HTMLElement | SVGElement) {
    if (write.current || batchWriting.current) return;
    if (tab === 'map' && mapSearch && isDetailSheet(value)) closeMapSearch();
    const focused = document.activeElement;
    const opener = target ?? (focused instanceof HTMLElement || focused instanceof SVGElement ? focused : null);
    const entry: SheetEntry = { id: operationId(), sheet: value, opener };
    setWriteError('');
    setSheetStack(stack => {
      const top = stack.at(-1);
      if (!top) return [entry];
      if (tab === 'map' && stack.length === 1 && isDetailSheet(top.sheet) && isDetailSheet(value)) {
        // Navigation buttons unmount with the old stop. Keep its external opener for the new one.
        const keepMounted = !routeOwnsDetail(top.sheet) && !routeOwnsDetail(value);
        return [{ ...(keepMounted ? top : entry), sheet: value, opener: opener?.closest('.field-sheet') ? top.opener : opener }];
      }
      const openingProductImages = top.sheet.kind === 'booth-tools' && top.sheet.view === 'edit'
        && value.kind === 'booth-tools' && value.view === 'product-images';
      if (top.sheet.kind === value.kind && !openingProductImages) {
        return [...stack.slice(0, -1), { ...top, sheet: value }];
      }
      return [...stack, entry];
    });
  }

  function updateTopSheet(previous: Sheet, value: Sheet) {
    setSheetStack(stack => {
      const top = stack.at(-1);
      return top?.sheet === previous ? [...stack.slice(0, -1), { ...top, sheet: value }] : stack;
    });
  }

  function popSheet(expected = sheet) {
    setSheetStack(stack => stack.at(-1)?.sheet === expected ? stack.slice(0, -1) : stack);
  }

  function closeSheet(expected = sheet) {
    if (write.current || batchWriting.current || visibleSheet.current !== expected) return false;
    popSheet(expected);
    setWriteError('');
    return true;
  }

  function clearSheets() {
    setSheetStack([]);
    setWriteError('');
  }

  // Successful edits skip intermediate tool drawers. Removal also dismisses the deleted detail.
  function finishBoothEdit(expected: Sheet, removed = false) {
    setSheetStack(stack => {
      if (stack.at(-1)?.sheet !== expected) return stack;
      let end = stack.length;
      while (end && ['location', 'booth-tools'].includes(stack[end - 1].sheet.kind)) end--;
      if (removed && end && isDetailSheet(stack[end - 1].sheet)) end--;
      return stack.slice(0, end);
    });
  }
  return {
    popSheet, openSheet, updateTopSheet, clearSheets, chooseTab, selectFieldMap, closeSheet, finishBoothEdit,
    showDeferred, selectNextFieldMap,
  };
}
