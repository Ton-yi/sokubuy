import { useTasksMessages } from '../../i18n/tasks.ts';

export function TweetAiBoothNoteField({ value, onChange, included, onInclude, disabled }: {
  value: string;
  onChange: (value: string) => void;
  included: boolean;
  onInclude: (included: boolean) => void;
  disabled?: boolean;
}) {
  const { t } = useTasksMessages();
  return <div className="tweet-ai-confirm-field">
    <label className="tweet-ai-confirm-field">
      <span>{t('aiBoothNoteLabel')}</span>
      <input type="text" value={value} maxLength={300} disabled={disabled}
        onChange={event => onChange(event.currentTarget.value)} />
    </label>
    <label className="tweet-ai-checkbox-line">
      <input type="checkbox" aria-label={t('aiIncludeBoothNote')} checked={included} disabled={disabled}
        onChange={event => onInclude(event.currentTarget.checked)} />
      <span>{t('aiIncludeBoothNote')}</span>
    </label>
  </div>;
}
