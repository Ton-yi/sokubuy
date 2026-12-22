import { useEffect, useId, useMemo, useRef, useState, type ClipboardEventHandler, type DragEventHandler, type ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import {
  type BoothExistingProduct,
  filterBoothExistingProducts,
  formatBoothProductReferencePrice,
  normalizeProductName,
} from '../lib/booth-product-catalog.ts';
import { useTasksMessages } from '../i18n/tasks.ts';
import './booth-product-combobox.css';

export type BoothProductNameComboboxProps = {
  id?: string;
  value: string;
  products: readonly BoothExistingProduct[];
  hideReferencePrice?: boolean;
  placeholder?: string;
  maxLength?: number;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  autoFocus?: boolean;
  className?: string;
  inputClassName?: string;
  ariaLabel?: string;
  ariaInvalid?: boolean;
  onChange: (value: string) => void;
  onSelectProduct: (product: BoothExistingProduct) => void;
  /** Inline element rendered inside the input on the right (e.g. an image upload icon button). */
  endAdornment?: ReactNode;
  /** Highlights the field while an image drag hovers it. */
  dragOver?: boolean;
  onPaste?: ClipboardEventHandler<HTMLInputElement>;
  onDragEnter?: DragEventHandler<HTMLElement>;
  onDragOver?: DragEventHandler<HTMLElement>;
  onDragLeave?: DragEventHandler<HTMLElement>;
  onDrop?: DragEventHandler<HTMLElement>;
};

const MAX_CHOICES = 60;

function describePriceRange(prices: readonly number[]): string {
  if (prices.length === 0) return '';
  if (prices.length === 1) return formatBoothProductReferencePrice(prices[0]);
  if (prices.length === 2) {
    return `${formatBoothProductReferencePrice(prices[0])} / ${formatBoothProductReferencePrice(prices[1])}`;
  }
  const first = prices[0];
  const last = prices[prices.length - 1];
  return `${formatBoothProductReferencePrice(first)}–${formatBoothProductReferencePrice(last)}`;
}

export default function BoothProductNameCombobox({
  id,
  value,
  products,
  hideReferencePrice,
  placeholder,
  maxLength,
  disabled,
  readOnly,
  required,
  autoFocus,
  className,
  inputClassName,
  ariaLabel,
  ariaInvalid,
  onChange,
  onSelectProduct,
  endAdornment,
  dragOver,
  onPaste,
  onDragEnter,
  onDragOver,
  onDragLeave,
  onDrop,
}: BoothProductNameComboboxProps) {
  const { t } = useTasksMessages();
  const reactId = useId();
  const baseId = id ?? reactId;
  const listId = `${baseId}-list`;
  const statusId = `${baseId}-status`;

  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [browseAll, setBrowseAll] = useState(false);
  const [active, setActive] = useState(-1);

  const hasProducts = products.length > 0;
  const showChevron = hasProducts && !disabled && !readOnly;

  const normalizedValue = useMemo(() => {
    const trimmed = value.trim();
    return trimmed ? normalizeProductName(trimmed) : '';
  }, [value]);
  const trimmed = value.trim();
  const hasExactMatch = normalizedValue
    ? products.some(product => product.key === normalizedValue)
    : false;

  const choices = useMemo(() => {
    if (!hasProducts) return [];
    if (browseAll) return products.slice(0, MAX_CHOICES);
    return filterBoothExistingProducts(products, value).slice(0, MAX_CHOICES);
  }, [products, value, hasProducts, browseAll]);

  const expanded = open && showChevron && choices.length > 0;
  const focusedOption = active >= 0 ? choices[active] : undefined;

  useEffect(() => {
    if (expanded && focusedOption) {
      document.getElementById(`${baseId}-${active}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [expanded, focusedOption?.key, active, baseId]);

  useEffect(() => {
    if (active >= choices.length) setActive(-1);
  }, [choices.length, active]);

  function choose(option: BoothExistingProduct) {
    onSelectProduct(option);
    setOpen(false);
    setBrowseAll(false);
    setActive(-1);
  }

  const showNewValueHint = expanded && !!trimmed && !hasExactMatch;
  const rootClassName = className ? `booth-product-combo ${className}` : 'booth-product-combo';
  const inputClass = inputClassName ? `booth-product-combo__input ${inputClassName}` : 'booth-product-combo__input';

  return (
    <div
      className={rootClassName}
      data-has-adornment={endAdornment ? '' : undefined}
      data-has-chevron={showChevron ? '' : undefined}
      data-drag-over={dragOver ? '' : undefined}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <input
        ref={inputRef}
        id={id}
        className={inputClass}
        value={value}
        type="text"
        role={showChevron ? 'combobox' : undefined}
        aria-autocomplete={showChevron ? 'list' : undefined}
        aria-expanded={showChevron ? expanded : undefined}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={expanded && focusedOption ? `${baseId}-${active}` : undefined}
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid || undefined}
        aria-describedby={showNewValueHint ? statusId : undefined}
        autoComplete="off"
        autoFocus={autoFocus}
        placeholder={placeholder}
        maxLength={maxLength}
        disabled={disabled}
        readOnly={readOnly}
        required={required}
        data-product-name
        onFocus={() => {
          if (showChevron) {
            setOpen(true);
            if (hasExactMatch) setBrowseAll(true);
          }
        }}
        onClick={() => {
          if (showChevron) {
            if (!open && hasExactMatch) setBrowseAll(true);
            setOpen(true);
          }
        }}
        onChange={event => {
          onChange(event.currentTarget.value);
          setBrowseAll(false);
          setActive(-1);
          if (showChevron) setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
          setBrowseAll(false);
          setActive(-1);
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (!showChevron) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (!choices.length) return;
            event.preventDefault();
            const down = event.key === 'ArrowDown';
            setOpen(true);
            setActive(previous =>
              !expanded || previous < 0
                ? down ? 0 : choices.length - 1
                : (previous + (down ? 1 : -1) + choices.length) % choices.length,
            );
          } else if (expanded && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            setBrowseAll(false);
            setActive(-1);
          } else if (expanded && focusedOption && event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            choose(focusedOption);
          }
        }}
        onPaste={onPaste}
      />
      {(endAdornment || showChevron) && (
        <div className="booth-product-combo__end">
          {endAdornment}
          {endAdornment && showChevron && <span className="booth-product-combo__divider" aria-hidden="true" />}
          {showChevron && (
            <button
              type="button"
              className="booth-product-combo__arrow"
              tabIndex={-1}
              aria-label={t('bpncShowExisting')}
              disabled={disabled}
              onMouseDown={event => event.preventDefault()}
              onPointerDown={event => event.preventDefault()}
              onClick={() => {
                if (expanded) {
                  setOpen(false);
                  setBrowseAll(false);
                } else {
                  inputRef.current?.focus();
                  setBrowseAll(true);
                  setOpen(true);
                }
                setActive(-1);
              }}
            >
              <ChevronDown size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {expanded && (
        <div className="booth-product-combo__popup">
          <ul id={listId} role="listbox" aria-label={t('bpncExistingOptions')}>
            {choices.map((option, index) => {
              const isExact = normalizedValue !== '' && option.key === normalizedValue;
              const prices = option.referencePrices;
              let priceNode: ReactNode = null;
              if (!hideReferencePrice) {
                if (option.referenceUnitPriceMinor != null) {
                  priceNode = (
                    <span className="booth-product-combo__price ui-mono" data-tone="known">
                      {formatBoothProductReferencePrice(option.referenceUnitPriceMinor)}
                    </span>
                  );
                } else if (prices && prices.length > 1) {
                  priceNode = (
                    <span className="booth-product-combo__price ui-mono" data-tone="conflict">
                      {describePriceRange(prices)}
                    </span>
                  );
                } else if (option.priceConflict) {
                  priceNode = (
                    <span className="booth-product-combo__price" data-tone="conflict">
                      {t('bpncMultiRefPrice')}
                    </span>
                  );
                } else {
                  priceNode = <span className="booth-product-combo__price-empty">{t('bpncNoPrice')}</span>;
                }
              }
              return (
                <li
                  key={option.key}
                  id={`${baseId}-${index}`}
                  role="option"
                  aria-selected={index === active}
                  data-exact={isExact || undefined}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => choose(option)}
                >
                  <span className="booth-product-combo__name">
                    {isExact && <Check size={13} aria-hidden="true" className="booth-product-combo__check" />}
                    <span>{option.name}</span>
                  </span>
                  {priceNode}
                </li>
              );
            })}
          </ul>
          {showNewValueHint && (
            <p id={statusId} role="status" className="booth-product-combo__hint">
              {t('bpncWillCreateNew', { name: trimmed })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
