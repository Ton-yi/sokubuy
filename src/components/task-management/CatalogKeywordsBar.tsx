import { useEffect, useRef, useState } from 'react';
import { PencilLine, RotateCcw, Sparkles, Tag, X } from 'lucide-react';
import {
  EVENT_SEARCH_KEYWORDS_MAX_LENGTH,
  isValidEventSearchKeywordsInput,
  normalizeEventSearchKeywords,
  splitEventSearchKeywords,
} from '../../lib/event-search-keywords.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { Button } from '../../ui/index.ts';

export type CatalogKeywordsBarProps = {
  eventName?: string;
  keywords: string | null;
  extraKeywords?: readonly string[];
  hasSearchResults: boolean;
  locked?: boolean;
  canEdit?: boolean;
  onSaveKeywords?: (nextKeywords: string | null, shouldRerun: boolean) => Promise<void>;
};

export function CatalogKeywordsBar({
  eventName,
  keywords,
  extraKeywords = [],
  hasSearchResults,
  locked = false,
  canEdit = false,
  onSaveKeywords,
}: CatalogKeywordsBarProps) {
  const { t } = useTasksMessages();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(keywords ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setDraft(keywords ?? '');
  }, [keywords, editing]);

  useEffect(() => {
    if (editing) inputRef.current?.focus({ preventScroll: true });
  }, [editing]);

  const aliasTokens = splitEventSearchKeywords(keywords);
  const seenLower = new Set(aliasTokens.map(k => k.toLowerCase()));
  if (eventName) seenLower.add(eventName.trim().toLowerCase());
  const backendExtras = extraKeywords.filter(k => {
    const clean = k.trim();
    if (!clean) return false;
    const key = clean.toLowerCase();
    if (seenLower.has(key)) return false;
    seenLower.add(key);
    return true;
  });
  const allAliasTokens = [...aliasTokens, ...backendExtras];
  const hasAliases = allAliasTokens.length > 0;
  const invalid = !isValidEventSearchKeywordsInput(draft);

  async function commitSave(rerun: boolean) {
    if (!onSaveKeywords || saving || locked || invalid) return;
    setSaving(true);
    setError(null);
    try {
      const normalized = normalizeEventSearchKeywords(draft);
      await onSaveKeywords(normalized, rerun);
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t('cfSingleFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="bcf-keywords" data-empty={!hasAliases ? 'true' : undefined}>
      <div className="bcf-keywords-row">
        <span className="bcf-keywords-label">
          <Tag size={12} aria-hidden="true" />
          {t('cfKeywordsBarLabel')}
        </span>
        <div className="bcf-keywords-pills">
          {eventName && (
            <span className="bcf-kw-pill" data-kind="event">
              {t('cfKeywordsEventTag', { name: eventName })}
            </span>
          )}
          {allAliasTokens.map(token => (
            <span key={token} className="bcf-kw-pill" data-kind="alias">
              {token}
            </span>
          ))}
          {!hasAliases && <span className="bcf-keywords-empty">{t('cfKeywordsEmptyHint')}</span>}
        </div>
        {canEdit && onSaveKeywords && !editing && (
          <Button
            variant={hasAliases ? 'ghost' : 'tonal'}
            size="sm"
            className="bcf-keywords-edit-btn"
            disabled={locked}
            onClick={() => { setError(null); setDraft(keywords ?? ''); setEditing(true); }}
          >
            {hasAliases ? <PencilLine size={12} aria-hidden="true" /> : <Sparkles size={12} aria-hidden="true" />}
            {t(hasAliases ? 'cfKeywordsEditBtn' : 'cfKeywordsQuickFillBtn')}
          </Button>
        )}
      </div>

      {editing && (
        <div className="bcf-keywords-editor">
          <input
            ref={inputRef}
            type="text"
            className="bcf-keywords-input"
            maxLength={EVENT_SEARCH_KEYWORDS_MAX_LENGTH}
            placeholder={t('cfKeywordsInputPh')}
            aria-label={t('cfKeywordsBarLabel')}
            aria-invalid={invalid || undefined}
            autoComplete="off"
            spellCheck={false}
            disabled={saving || locked}
            value={draft}
            onChange={event => { setDraft(event.currentTarget.value); setError(null); }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void commitSave(hasSearchResults);
              } else if (event.key === 'Escape') {
                event.stopPropagation();
                setEditing(false);
                setError(null);
              }
            }}
          />
          <div className="bcf-keywords-editor-actions">
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={locked || saving || invalid}
              onClick={() => void commitSave(hasSearchResults)}
            >
              {!saving && hasSearchResults && <RotateCcw size={12} aria-hidden="true" />}
              {saving ? t('cfKeywordsSaving') : t(hasSearchResults ? 'cfKeywordsSaveAndRerun' : 'cfKeywordsSaveOnly')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={saving}
              aria-label={t('commonCancel')}
              onClick={() => { setEditing(false); setError(null); }}
            >
              <X size={13} aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}
      {invalid && <p className="bcf-text" data-tone="error" role="alert">{t('cfKeywordsInvalid')}</p>}
      {error && <p className="bcf-text" data-tone="error" role="alert">{error}</p>}
    </div>
  );
}
