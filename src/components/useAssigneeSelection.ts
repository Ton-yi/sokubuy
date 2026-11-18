import { useState } from 'react';

export function selectedAssignees(current: readonly string[], choices: ReadonlyMap<string, boolean>) {
  const selected = new Set(current);
  for (const [id, checked] of choices) {
    if (checked) selected.add(id);
    else selected.delete(id);
  }
  return selected;
}

export function useAssigneeSelection(current: readonly string[]) {
  const [choices, setChoices] = useState(() => new Map<string, boolean>());
  const selected = selectedAssignees(current, choices);
  const changed = selected.size !== current.length || current.some(id => !selected.has(id));

  function toggle(id: string, checked: boolean) {
    setChoices(previous => {
      const next = new Map(previous);
      if (checked === current.includes(id)) next.delete(id);
      else next.set(id, checked);
      return next;
    });
  }

  return { selected, changed, toggle, reset: () => setChoices(new Map()) };
}
