/** Volume down commits a real purchase. Even when focus is outside the drawer, the assistant owns the keyboard. */
export function handleLiveRouteKey(
  event: KeyboardEvent,
  context: { assistantOpen: boolean; editable: boolean },
  commands: { complete: () => void; step: (direction: -1 | 1) => void },
) {
  if (context.assistantOpen || context.editable || event.defaultPrevented || event.repeat || event.isComposing
    || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const key = [event.key, event.code];
  if (key.some(value => value === 'AudioVolumeDown' || value === 'VolumeDown')) {
    event.preventDefault();
    void commands.complete();
    return;
  }
  const backward = key.some(value => ['ArrowLeft', 'AudioVolumeUp', 'VolumeUp'].includes(value));
  if (!backward && !key.includes('ArrowRight')) return;
  event.preventDefault();
  commands.step(backward ? -1 : 1);
}
