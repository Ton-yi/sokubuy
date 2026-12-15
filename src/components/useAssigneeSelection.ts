import { useState } from 'react';

export function selectedAssignees(current: readonly string[], choices: ReadonlyMap<string, boolean>) {
  const selected = new Set(current);
  for (const [id, checked] of choices) {
    if (checked) selected.add(id);
    else selected.delete(id);
  }
  return selected;
}

export function assigneeSelectionChoicesForReplace(
  current: readonly string[],
  nextIds: readonly string[],
): Map<string, boolean> {
  const baseline = new Set(current);
  const target = new Set(nextIds);
  const choices = new Map<string, boolean>();
  for (const id of baseline) {
    if (!target.has(id)) choices.set(id, false);
  }
  for (const id of target) {
    if (!baseline.has(id)) choices.set(id, true);
  }
  return choices;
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

  function replace(nextIds: readonly string[]) {
    setChoices(assigneeSelectionChoicesForReplace(current, nextIds));
  }

  return { selected, changed, toggle, replace, reset: () => setChoices(new Map()) };
}
