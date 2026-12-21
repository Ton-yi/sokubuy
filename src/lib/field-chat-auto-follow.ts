import type { FieldChatRoom } from './field-chat.ts';

export type FieldChatMapContext = {
  hallId: string | null;
  eventDay: string | null;
};

export type FieldChatAutoFollowState = {
  lastContextKey: string | null;
  manualOverrideContextKey: string | null;
  manualRoomId: string | null;
};

export type FieldChatAutoFollowInput = {
  enabled: boolean;
  context: FieldChatMapContext;
  rooms: readonly FieldChatRoom[];
  currentRoomId: string | null;
  /** Set true when auto-follow was just toggled from OFF -> ON so it snaps immediately to the current map's best match. */
  justEnabled?: boolean;
};

export type FieldChatAutoFollowResult = {
  nextState: FieldChatAutoFollowState;
  nextRoomId: string | null;
  didAutoSwitch: boolean;
};

export function fieldChatMapContextKey(context: FieldChatMapContext): string {
  return `${context.eventDay ?? '__none__'}::${context.hallId ?? '__none__'}`;
}

export function createFieldChatAutoFollowState(): FieldChatAutoFollowState {
  return {
    lastContextKey: null,
    manualOverrideContextKey: null,
    manualRoomId: null,
  };
}

function stableSortByOrder<T extends FieldChatRoom>(rooms: readonly T[]): T[] {
  return rooms
    .map((room, index) => ({ room, index }))
    .sort((a, b) => {
      const orderDiff = (a.room.sortOrder ?? 0) - (b.room.sortOrder ?? 0);
      return orderDiff !== 0 ? orderDiff : a.index - b.index;
    })
    .map(entry => entry.room);
}

/**
 * Resolves the best active chat room for a map's `(hallId, eventDay)` context.
 * Priority: `(hallId, eventDay) > (hallId, null) > (null, eventDay) > main`,
 * skipping archived rooms and respecting `sortOrder` (then list order) within the same tier.
 */
export function resolveAutoFollowChatRoom<T extends FieldChatRoom>(
  rooms: readonly T[],
  context: FieldChatMapContext,
): T | null {
  const active = stableSortByOrder(rooms.filter(room => !room.archivedAt));
  if (!active.length) return null;

  const hallId = context.hallId ?? null;
  const eventDay = context.eventDay ?? null;

  if (hallId !== null && eventDay !== null) {
    const hallDay = active.find(room => (room.hallId ?? null) === hallId && room.eventDay === eventDay);
    if (hallDay) return hallDay;
  }

  if (hallId !== null) {
    const hallCrossDay = active.find(room => (room.hallId ?? null) === hallId && room.eventDay === null);
    if (hallCrossDay) return hallCrossDay;
  }

  if (eventDay !== null) {
    // Only day rooms and unbound custom day rooms qualify here; legacy venue rooms
    // always have hallId=null and must not hijack auto-follow for an unrelated venue.
    const dayRoom = active.find(
      room => (room.hallId ?? null) === null && room.eventDay === eventDay && (room.kind === 'day' || room.kind === 'custom'),
    );
    if (dayRoom) return dayRoom;
  }

  const mainRoom = active.find(room => room.kind === 'main');
  if (mainRoom) return mainRoom;

  return active[0] ?? null;
}

/**
 * Records an explicit manual room selection so auto-follow stays on the user's chosen room
 * while the active map's `(hallId, eventDay)` stays unchanged.
 */
export function recordManualChatRoomSelect(
  _state: FieldChatAutoFollowState,
  context: FieldChatMapContext,
  roomId: string,
): FieldChatAutoFollowState {
  const contextKey = fieldChatMapContextKey(context);
  return {
    lastContextKey: contextKey,
    manualOverrideContextKey: contextKey,
    manualRoomId: roomId,
  };
}

/**
 * Computes the next active chat room and override state when the map/day context,
 * available room catalog, or auto-follow preference changes.
 */
export function reconcileAutoFollowChatRoom(
  state: FieldChatAutoFollowState,
  input: FieldChatAutoFollowInput,
): FieldChatAutoFollowResult {
  const { enabled, context, rooms, currentRoomId, justEnabled = false } = input;
  const activeRooms = rooms.filter(room => !room.archivedAt);
  const contextKey = fieldChatMapContextKey(context);

  if (!enabled) {
    return {
      nextState: {
        lastContextKey: contextKey,
        manualOverrideContextKey: null,
        manualRoomId: null,
      },
      nextRoomId: currentRoomId,
      didAutoSwitch: false,
    };
  }

  // Wait until rooms are loaded before consuming the initial auto-follow transition.
  if (!activeRooms.length) {
    return {
      nextState: state,
      nextRoomId: currentRoomId,
      didAutoSwitch: false,
    };
  }

  const contextChanged = state.lastContextKey !== null && state.lastContextKey !== contextKey;
  const currentAvailable = Boolean(currentRoomId && activeRooms.some(room => room.id === currentRoomId));

  if (justEnabled || contextChanged || state.lastContextKey === null) {
    const target = resolveAutoFollowChatRoom(activeRooms, context);
    const nextRoomId = target?.id ?? currentRoomId;
    return {
      nextState: {
        lastContextKey: contextKey,
        manualOverrideContextKey: null,
        manualRoomId: null,
      },
      nextRoomId,
      didAutoSwitch: Boolean(target && target.id !== currentRoomId),
    };
  }

  // Same (hallId, eventDay) context: honor manual override as long as that room remains active.
  if (state.manualOverrideContextKey === contextKey) {
    const manualAvailable = Boolean(state.manualRoomId && activeRooms.some(room => room.id === state.manualRoomId));
    if (manualAvailable) {
      return {
        nextState: state,
        nextRoomId: currentRoomId ?? state.manualRoomId,
        didAutoSwitch: false,
      };
    }
  }

  if (currentAvailable) {
    return {
      nextState: {
        lastContextKey: contextKey,
        manualOverrideContextKey: null,
        manualRoomId: null,
      },
      nextRoomId: currentRoomId,
      didAutoSwitch: false,
    };
  }

  const target = resolveAutoFollowChatRoom(activeRooms, context);
  const nextRoomId = target?.id ?? currentRoomId;
  return {
    nextState: {
      lastContextKey: contextKey,
      manualOverrideContextKey: null,
      manualRoomId: null,
    },
    nextRoomId,
    didAutoSwitch: Boolean(target && target.id !== currentRoomId),
  };
}
