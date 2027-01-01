import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import type { ReactNode, Ref } from 'react';
import type { FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';

export default function FieldTodoRows({ groups, renderCard, focusedId, focusTarget }: {
  groups: readonly FieldBoothTodo[];
  renderCard: (group: FieldBoothTodo) => ReactNode;
  focusedId?: string;
  focusTarget?: Ref<HTMLDivElement>;
}) {
  const displayCode = useBoothCodeDisplay();
  const { t } = useFieldDeepMessages();
  return <div className="field-task-list">{groups.map(group => {
    const focused = group.id === focusedId;
    return <div key={group.id} ref={focused ? focusTarget : undefined} data-field-todo-booth={group.id}
      data-chat-focused={focused || undefined} tabIndex={focused ? -1 : undefined}
      role={focused ? 'group' : undefined} aria-label={focused ? t('todoRowLocatedAria', { code: displayCode(group.task.boothCode) }) : undefined}>
      {renderCard(group)}
    </div>;
  })}</div>;
}
