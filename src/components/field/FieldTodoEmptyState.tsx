import { ClipboardList, Clock3, LoaderCircle, RotateCcw, Search, type LucideIcon } from 'lucide-react';
import { useFieldMessages } from '../../i18n/field.ts';
import { useFieldV090Wave2Messages } from '../../i18n/field-v090-wave2.ts';
import { Button } from '../../ui/Button.tsx';
import { countNonDeferralBoothFilters, type FieldBoothSharedFilter } from './field-booth-filter-engine.ts';
import './field-todo-empty.css';

export type FieldTodoEmptyInput = {
  /** No data yet and no read error. */
  loading: boolean;
  searchingComments: boolean;
  filter?: FieldBoothSharedFilter;
  /** The to-do search box holds at least one term. */
  hasSearchTerms: boolean;
  /** A deferral list is being viewed. */
  inDeferred: boolean;
  /** Booths currently deferred in any list; the regular to-do list leaves them out. */
  deferredBoothCount: number;
};

export type FieldTodoEmptyKind =
  | 'loading' | 'searching-comments' | 'no-match' | 'no-deferred' | 'all-deferred' | 'no-todos';

/** First match wins. Only `no-match` can be fixed by a reset, so only that one offers the button. */
export function resolveFieldTodoEmptyKind({
  loading, searchingComments, filter, hasSearchTerms, inDeferred, deferredBoothCount,
}: FieldTodoEmptyInput): FieldTodoEmptyKind {
  if (loading) return 'loading';
  if (searchingComments) return 'searching-comments';
  if (hasSearchTerms || (filter && countNonDeferralBoothFilters(filter) > 0)) return 'no-match';
  if (inDeferred) return 'no-deferred';
  return deferredBoothCount > 0 ? 'all-deferred' : 'no-todos';
}

const icons: Record<FieldTodoEmptyKind, LucideIcon> = {
  loading: LoaderCircle,
  'searching-comments': LoaderCircle,
  'no-match': Search,
  'no-deferred': Clock3,
  'all-deferred': Clock3,
  'no-todos': ClipboardList,
};

export type FieldTodoEmptyStateProps = FieldTodoEmptyInput & {
  /**
   * Clears the filters and the search text; the viewed list and the sort order stay. The button unmounts right
   * after, so the caller also moves focus to the list and announces `filterResetDone`.
   */
  onResetFilters: () => void;
};

export default function FieldTodoEmptyState({ onResetFilters, ...input }: FieldTodoEmptyStateProps) {
  const { t } = useFieldMessages();
  const { t: t2 } = useFieldV090Wave2Messages();
  const kind = resolveFieldTodoEmptyKind(input);
  const Icon = icons[kind];
  const messages: Record<FieldTodoEmptyKind, string> = {
    loading: t('emptyLoadingTasks'),
    'searching-comments': t('emptySearchingComments'),
    'no-match': t('emptyNoMatchingTodos'),
    'no-deferred': t('emptyNoDeferred'),
    'all-deferred': t2('emptyAllDeferred'),
    'no-todos': t2('emptyNoTodos'),
  };

  return (
    <div className="field-todo-empty" data-kind={kind}>
      <Icon className="field-todo-empty__icon" size={28} strokeWidth={1.8} aria-hidden="true" />
      <p role="status">{messages[kind]}</p>
      {kind === 'no-match' && (
        <Button variant="tonal" size="lg" shape="pill" onClick={() => onResetFilters()}>
          <RotateCcw size={16} aria-hidden="true" />
          {t2('filterResetAria')}
        </Button>
      )}
    </div>
  );
}
