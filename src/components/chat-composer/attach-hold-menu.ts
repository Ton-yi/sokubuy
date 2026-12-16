export const ATTACH_HOLD_DELAY_MS = 235;
export const ATTACH_HOLD_MOVE_TOLERANCE_PX = 10;
export const ATTACH_MENU_HIT_PAD_PX = 6;

export type AttachMenuItemRect = {
  id: string;
  disabled?: boolean;
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export type AttachHoldState =
  | { phase: 'idle' }
  | { phase: 'pressing'; pointerId: number; startX: number; startY: number }
  | { phase: 'open'; pointerId: number; startX: number; startY: number; activeId: string | null }
  | { phase: 'cancelled'; pointerId: number };

export const INITIAL_ATTACH_HOLD_STATE: AttachHoldState = { phase: 'idle' };

export type AttachHoldFinishResult = {
  state: AttachHoldState;
  outcome: 'none' | 'tap' | 'execute' | 'cancel';
  executedId: string | null;
};

export function hitTestAttachMenuItems(
  point: { x: number; y: number },
  items: readonly AttachMenuItemRect[],
  padPx: number = ATTACH_MENU_HIT_PAD_PX,
): string | null {
  let bestId: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const item of items) {
    if (item.disabled) continue;
    if (
      point.x >= item.left - padPx
      && point.x <= item.right + padPx
      && point.y >= item.top - padPx
      && point.y <= item.bottom + padPx
    ) {
      const centerX = (item.left + item.right) / 2;
      const centerY = (item.top + item.bottom) / 2;
      const distance = Math.hypot(point.x - centerX, point.y - centerY);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestId = item.id;
      }
    }
  }
  return bestId;
}

export function beginAttachHold(
  pointerId: number,
  point: { x: number; y: number },
): AttachHoldState {
  return {
    phase: 'pressing',
    pointerId,
    startX: point.x,
    startY: point.y,
  };
}

export function openAttachHoldMenu(
  state: AttachHoldState,
  pointerId: number,
): AttachHoldState {
  if (state.phase !== 'pressing' || state.pointerId !== pointerId) return state;
  return {
    phase: 'open',
    pointerId,
    startX: state.startX,
    startY: state.startY,
    activeId: null,
  };
}

export function moveAttachHold(
  state: AttachHoldState,
  pointerId: number,
  point: { x: number; y: number },
  items: readonly AttachMenuItemRect[],
  padPx: number = ATTACH_MENU_HIT_PAD_PX,
): AttachHoldState {
  if (state.phase === 'idle' || state.phase === 'cancelled' || state.pointerId !== pointerId) {
    return state;
  }
  if (state.phase === 'pressing') {
    if (Math.hypot(point.x - state.startX, point.y - state.startY) > ATTACH_HOLD_MOVE_TOLERANCE_PX) {
      return { phase: 'cancelled', pointerId };
    }
    return state;
  }
  const activeId = hitTestAttachMenuItems(point, items, padPx);
  if (activeId === state.activeId) return state;
  return { ...state, activeId };
}

export function finishAttachHold(
  state: AttachHoldState,
  pointerId: number,
): AttachHoldFinishResult {
  if (state.phase === 'idle' || state.pointerId !== pointerId) {
    return { state, outcome: 'none', executedId: null };
  }
  if (state.phase === 'pressing') {
    return { state: INITIAL_ATTACH_HOLD_STATE, outcome: 'tap', executedId: null };
  }
  if (state.phase === 'open') {
    if (state.activeId !== null) {
      return { state: INITIAL_ATTACH_HOLD_STATE, outcome: 'execute', executedId: state.activeId };
    }
    return { state: INITIAL_ATTACH_HOLD_STATE, outcome: 'cancel', executedId: null };
  }
  return { state: INITIAL_ATTACH_HOLD_STATE, outcome: 'cancel', executedId: null };
}

export function cancelAttachHold(
  state: AttachHoldState,
  pointerId?: number,
): AttachHoldState {
  if (state.phase === 'idle') return state;
  if (pointerId !== undefined && state.pointerId !== pointerId) return state;
  return INITIAL_ATTACH_HOLD_STATE;
}
