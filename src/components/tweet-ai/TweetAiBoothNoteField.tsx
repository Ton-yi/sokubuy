export function TweetAiBoothNoteField({ value, onChange, included, onInclude, disabled }: {
  value: string;
  onChange: (value: string) => void;
  included: boolean;
  onInclude: (included: boolean) => void;
  disabled?: boolean;
}) {
  return <div className="tweet-ai-confirm-field">
    <label className="tweet-ai-confirm-field">
      <span>摊位备注</span>
      <input type="text" value={value} maxLength={300} disabled={disabled}
        onChange={event => onChange(event.currentTarget.value)} />
    </label>
    <label className="tweet-ai-checkbox-line">
      <input type="checkbox" aria-label="带入摊位备注" checked={included} disabled={disabled}
        onChange={event => onInclude(event.currentTarget.checked)} />
      <span>带入摊位备注</span>
    </label>
  </div>;
}
