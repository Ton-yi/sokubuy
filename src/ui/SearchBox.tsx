import { useRef, type ComponentPropsWithoutRef, type KeyboardEvent, type RefObject } from 'react';
import { Search, X } from 'lucide-react';

/*
 * Styles live in `search-box.css`, loaded by `ui-foundation.css`. Import this file directly:
 * going through `src/ui/index.ts` would pull every primitive into the first-load chunk.
 */

type NativeInputProps = Omit<
  ComponentPropsWithoutRef<'input'>,
  'type' | 'value' | 'defaultValue' | 'onChange' | 'className' | 'children'
>;

export type SearchBoxProps = NativeInputProps & {
  value: string;
  onValueChange: (value: string) => void;
  /** Required: a placeholder is gone as soon as the user types. */
  'aria-label': string;
  clearLabel: string;
  /** Applied to the frame, not to the input. */
  className?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
};

export function SearchBox({
  value, onValueChange, clearLabel, className, inputRef, disabled, onKeyDown, ...inputProps
}: SearchBoxProps) {
  const ownRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? ownRef;
  const filled = value.length > 0;

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.key !== 'Escape' || event.nativeEvent.isComposing || !filled) return;
    // The first Escape only clears the text. An empty field leaves the key to the surrounding panel.
    event.preventDefault();
    event.stopPropagation();
    onValueChange('');
  }

  // The frame is a <div>: inside a <label>, the clear button would join the field's name and click area.
  return (
    <div className={className ? `ui-search-box ${className}` : 'ui-search-box'} data-filled={filled ? '' : undefined}>
      <Search size={16} aria-hidden="true" />
      <input
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="search"
        {...inputProps}
        ref={ref}
        type="search"
        value={value}
        disabled={disabled}
        onChange={event => onValueChange(event.currentTarget.value)}
        onKeyDown={handleKeyDown}
      />
      {filled && !disabled && (
        <button
          type="button"
          aria-label={clearLabel}
          // Keeps the caret in the field, so a phone keyboard does not close and reopen.
          onMouseDown={event => event.preventDefault()}
          onClick={() => {
            onValueChange('');
            ref.current?.focus({ preventScroll: true });
          }}
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
