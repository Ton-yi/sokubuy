import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Sparkles } from 'lucide-react';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import { EVENT_SEARCH_KEYWORDS_MAX_LENGTH } from '../../lib/event-search-keywords.ts';
import './event-studio-upgrade.css';

/**
 * Optional search aliases for the AI catalogue finder, folded under the event name.
 * Starts open only when there is already something to show.
 */
export function ActivitySearchKeywordsField({ id, value, onChange, disabled = false, invalid = false }: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const { t } = useWorkspaceMessages();
  const [expanded, setExpanded] = useState(() => Boolean(value.trim()));
  const knownValue = useRef(value);

  // A value that was not typed here (draft restored or cleared, another event selected) sets the fold again.
  useEffect(() => {
    if (value === knownValue.current) return;
    knownValue.current = value;
    setExpanded(Boolean(value.trim()));
  }, [value]);

  const count = value.trim().length;
  // An invalid value blocks saving, so its message must never be folded away.
  const open = expanded || invalid;
  const panelId = `${id}-panel`;
  const helpId = `${id}-help`;

  return (
    <div className="esu-kw" data-open={open || undefined}>
      <button type="button" className="esu-kw-toggle" aria-expanded={open} aria-controls={panelId}
        onClick={() => setExpanded(invalid || !open)}>
        <ChevronRight className="esu-kw-chevron" size={13} aria-hidden="true" />
        <Sparkles className="esu-kw-spark" size={12} aria-hidden="true" />
        <span className="esu-kw-title">{t('actSearchKeywordsToggle')}</span>
        {count > 0 && <span className="esu-kw-pill ui-num" aria-hidden="true">{count}</span>}
      </button>
      <div id={panelId} className="esu-kw-panel" inert={!open}>
        <div className="esu-kw-clip">
          <div className="esu-kw-body">
            <div className="esu-kw-box" data-invalid={invalid || undefined}>
              <input id={id} type="text" maxLength={EVENT_SEARCH_KEYWORDS_MAX_LENGTH}
                aria-label={t('actSearchKeywordsLabel')} aria-describedby={helpId} aria-invalid={invalid || undefined}
                placeholder={t('actSearchKeywordsPlaceholder')} autoComplete="off" spellCheck={false}
                value={value} disabled={disabled}
                onChange={event => {
                  knownValue.current = event.currentTarget.value;
                  onChange(event.currentTarget.value);
                }} />
              <span className="esu-kw-count ui-num" aria-hidden="true">{count}/{EVENT_SEARCH_KEYWORDS_MAX_LENGTH}</span>
            </div>
            {invalid
              ? <p id={helpId} className="esu-kw-help" data-tone="danger" role="alert">{t('actSearchKeywordsTooLong')}</p>
              : <p id={helpId} className="esu-kw-help">{t('actSearchKeywordsHelp')}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
