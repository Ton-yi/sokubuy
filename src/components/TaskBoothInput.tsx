import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronDown } from 'lucide-react';
import type { NumberingRule } from '../domain/types.ts';
import { hallBoothIndex, splitTaskEntryBoothInput, taskEntryBoothCandidates } from '../lib/task-entry-booth.ts';
import type { TaskEntryBooth } from '../lib/task-entry.ts';
import { useTasksMessages } from '../i18n/tasks.ts';
import './task-entry.css';

type Suggestion = { key: string; label: string; displayLabel?: string; tag?: string; tagTone?: 'team' | 'event' };
type InitialBooth = { code?: string; boothId?: string; partnerId?: string };
type BoothExceptions = { ignoreIndependentBoothId?: string; ignoreJoinedBoothId?: string };

const noBooths: readonly TaskEntryBooth[] = [];
const maxBoothName = 200;

export function TaskEntryCombobox({ label, labelEnd, message, hideOptions, value, onChange, onChoose, onConfirm,
  suggestions, placeholder, emptyText, newValueHint, maxLength, disabled, required, inputRef }: {
  label: string;
  labelEnd?: ReactNode;
  message?: string;
  hideOptions?: boolean;
  value: string;
  onChange: (value: string) => void;
  onChoose: (option: Suggestion) => void;
  onConfirm?: () => void;
  suggestions: readonly Suggestion[];
  placeholder: string;
  emptyText: string;
  newValueHint?: string;
  maxLength: number;
  disabled?: boolean;
  required?: boolean;
  /** 外部聚焦用：与内部输入框同步同一个节点。 */
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useTasksMessages();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const setInput = (node: HTMLInputElement | null) => {
    input.current = node;
    if (inputRef) inputRef.current = node;
  };
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const choices = suggestions.slice(0, 80);
  const focusedOption = choices[active];
  const expanded = open && !disabled && !hideOptions;

  function choose(option: Suggestion) {
    onChoose(option);
    setOpen(false);
    setActive(-1);
  }

  useEffect(() => {
    if (expanded && focusedOption) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [expanded, focusedOption?.key, active, id]);

  return <div className="task-entry-combo">
    <div className="task-entry-combo-heading"><label htmlFor={`${id}-input`}>{label}</label>{labelEnd}</div>
    <div className="task-entry-combo-input" data-options-hidden={hideOptions || undefined}>
      <input ref={setInput} id={`${id}-input`} value={value} role="combobox" aria-autocomplete={hideOptions ? 'none' : 'list'} aria-expanded={expanded}
        aria-controls={expanded ? `${id}-list` : undefined} aria-activedescendant={expanded && focusedOption ? `${id}-${active}` : undefined}
        aria-invalid={message ? true : undefined} aria-describedby={message ? `${id}-message` : undefined}
        autoComplete="off" placeholder={placeholder} maxLength={maxLength} disabled={disabled} required={required}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onChange={event => {
          onChange(event.currentTarget.value);
          setActive(-1);
          setOpen(true);
        }} onBlur={() => {
          onConfirm?.();
          setOpen(false);
          setActive(-1);
        }} onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (!hideOptions && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            const down = event.key === 'ArrowDown';
            setOpen(true);
            if (choices.length) setActive(previous => !expanded || previous < 0 ? down ? 0 : choices.length - 1
              : (previous + (down ? 1 : -1) + choices.length) % choices.length);
          } else if (expanded && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            setActive(-1);
          } else if (expanded && focusedOption && event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            choose(focusedOption);
          } else if ((expanded || hideOptions) && event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault();
            event.stopPropagation();
            onConfirm?.();
            setOpen(false);
          }
        }} />
      {!hideOptions && <button type="button" className="task-entry-combo-arrow" tabIndex={-1} aria-label={t('tbiShowListAria', { label })} disabled={disabled}
        onMouseDown={event => event.preventDefault()} onPointerDown={event => event.preventDefault()} onClick={() => {
          if (expanded) setOpen(false);
          else {
            input.current?.focus();
            setOpen(true);
          }
          setActive(-1);
        }}><ChevronDown size={15} aria-hidden="true" /></button>}
    </div>
    {message && <p className="task-entry-booth-warning" id={`${id}-message`} role="status">{message}</p>}
    {expanded && <div className="task-entry-options">
      <ul id={`${id}-list`} role="listbox" aria-label={t('tbiOptionsAria', { label })}>
        {choices.map((option, index) => <li key={option.key} id={`${id}-${index}`} role="option" aria-selected={index === active}
          onMouseDown={event => event.preventDefault()} onClick={() => choose(option)}>
          <span className="task-entry-option-label">{option.displayLabel ?? option.label}</span>
          {option.tag && <span className="task-entry-option-tag" data-tone={option.tagTone}>{option.tag}</span>}
        </li>)}
      </ul>
      {newValueHint ? <p role="status">{newValueHint}</p> : choices.length === 0 && <p role="status">{emptyText}</p>}
    </div>}
  </div>;
}

export function useTaskBoothInput(booths = noBooths, initial: InitialBooth = {}, exceptions: BoothExceptions = {}, numbering?: NumberingRule,
  current?: TaskEntryBooth) {
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const [enteredValue, setValue] = useState(initial.code);
  const [chosen, setChosen] = useState(() => initial.boothId ? { id: initial.boothId, partnerId: initial.partnerId } : undefined);
  const [customCircleName, setCustomCircleName] = useState<{ key: string; value: string }>();
  const [confirmedName, setConfirmedName] = useState<string>();
  const value = enteredValue ?? (chosen && hallBoothIndex(booths).byId.get(chosen.id)?.code) ?? '';
  const input = splitTaskEntryBoothInput(value);
  const candidates = useMemo(() => taskEntryBoothCandidates(booths, input.code, numbering), [booths, input.code, numbering]);
  const { joined: pair, joinedRequested, match } = candidates;
  const joined = pair && (!chosen || (pair.left.id === chosen.id && (!chosen.partnerId || pair.right.id === chosen.partnerId)))
    ? pair : undefined;
  const booth = joinedRequested ? joined?.left : chosen ? hallBoothIndex(booths).byId.get(chosen.id) : match;
  const point = current && current.id === booth?.id ? current : booth;
  const selected = joined ? point?.joinedBooth : point;
  const code = joined?.code ?? booth?.code ?? input.code.trim();
  const boothKey = joined ? `${joined.left.id}/${joined.right.id}` : booth?.id ?? '';
  const activeCustomCircle = boothKey && customCircleName?.key === boothKey ? customCircleName.value : undefined;
  const existingBoothName = selected?.boothName ?? null;
  const boothName = activeCustomCircle !== undefined
    ? (activeCustomCircle.trim() ? activeCustomCircle : undefined)
    : input.boothName;
  const circleNameValue = activeCustomCircle !== undefined
    ? activeCustomCircle
    : (input.boothName ?? existingBoothName ?? '');
  const nameChangeKey = existingBoothName && boothName && boothName !== existingBoothName
    ? JSON.stringify([booth?.id, joined?.right.id, existingBoothName, boothName]) : undefined;
  const nameChangeUnconfirmed = Boolean(nameChangeKey && nameChangeKey !== confirmedName);
  const occupiedHalves = joined ? [joined.left, joined.right].filter(half => half.hasIndependentTasks
    && half.id !== exceptions.ignoreIndependentBoothId) : [];
  let locationError: string | undefined;
  if (joinedRequested && !joined) locationError = t('tbiJoinedHalfRequired');
  else if (occupiedHalves.length) locationError = t('tbiHalfOccupiedError', { codes: occupiedHalves.map(half => displayCode(half.code)).join('、') });
  else if (!joined && booth?.joinedBooth?.hasTasks && booth.joinedBooth.id !== exceptions.ignoreJoinedBoothId) {
    locationError = t('tbiAlreadyJoinedError', { code: displayCode(booth.code), joined: displayCode(booth.joinedBooth.code) });
  }
  const nameError = boothName !== undefined && [...boothName].length > maxBoothName
    ? t('tbiCircleNameTooLong', { max: maxBoothName }) : undefined;
  const error = locationError ?? nameError;

  function change(next: string) {
    const nextSplit = splitTaskEntryBoothInput(next);
    setValue(next);
    if (nextSplit.code !== input.code) {
      setChosen(undefined);
      setCustomCircleName(undefined);
    } else if (nextSplit.boothName !== undefined) {
      setCustomCircleName(undefined);
    }
    setConfirmedName(undefined);
  }

  function reset(next = '') {
    setValue(next);
    setChosen(undefined);
    setCustomCircleName(undefined);
    setConfirmedName(undefined);
  }

  function setCircleName(next: string) {
    if (!boothKey) return;
    if (input.suffix) setValue(code);
    setCustomCircleName({ key: boothKey, value: next });
    setConfirmedName(undefined);
  }

  function clearCircleName() {
    setCustomCircleName(undefined);
    setConfirmedName(undefined);
  }

  function confirm(suffix = input.suffix) {
    if (!booth) return;
    setChosen({ id: booth.id, partnerId: joined?.right.id });
    setValue(code + suffix);
    if (!suffix && activeCustomCircle === undefined) setConfirmedName(undefined);
  }

  return { value, code, booth, joined, selected, boothName, existingBoothName, circleNameValue, nameChangeUnconfirmed,
    locationError, nameError, error,
    hideOptions: joinedRequested || (!!booth && !!input.suffix),
    suggestions: candidates.suggestions.slice(0, 80).map(option => ({ key: option.id, label: option.code, displayLabel: displayCode(option.code) })),
    change, reset, confirm, setCircleName, clearCircleName,
    choose(option: Suggestion) {
      const active = hallBoothIndex(booths).byId.get(option.key)?.joinedBooth;
      if (active?.hasTasks && active.id !== exceptions.ignoreJoinedBoothId && active.boothIds.length === 2) {
        setChosen({ id: active.boothIds[0], partnerId: active.boothIds[1] });
        setValue(active.code);
      } else {
        setChosen({ id: option.key, partnerId: undefined });
        setValue(option.label + input.suffix);
      }
      setCustomCircleName(undefined);
      setConfirmedName(undefined);
    },
    confirmName() { setConfirmedName(nameChangeKey); },
  };
}

export function TaskBoothInput({ field, label, placeholder, disabled, required = true,
  message, hideCircleNamePreview = false, hideNameConfirm = false, onChange, labelEnd, inputRef }: {
  field: ReturnType<typeof useTaskBoothInput>;
  label?: string;
  /** 追加在摊位标题列尾端的内容（如单展厅名称胶囊）。 */
  labelEnd?: ReactNode;
  inputRef?: RefObject<HTMLInputElement | null>;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  message?: string;
  hideCircleNamePreview?: boolean;
  hideNameConfirm?: boolean;
  onChange?: () => void;
}) {
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const resolvedLabel = label ?? t('tbiBoothLabel');
  const resolvedPlaceholder = placeholder ?? t('tbiBoothPlaceholder');
  const displayedName = field.booth && !field.error ? field.boothName ?? field.existingBoothName : undefined;
  return <>
    <TaskEntryCombobox label={resolvedLabel} value={field.value} maxLength={2 * (80 + maxBoothName) + 1} placeholder={resolvedPlaceholder}
      disabled={disabled} required={required} inputRef={inputRef} labelEnd={<>
        {!hideCircleNamePreview && displayedName && <span className="task-entry-booth-name" title={displayedName}>{displayedName}</span>}
        {field.joined && !field.locationError && <span className="task-entry-joined-tag"
          title={`${displayCode(field.joined.left.code)} ＋ ${displayCode(field.joined.right.code)}`}>{t('commonJoinedBooth')}</span>}
        {labelEnd}
      </>} hideOptions={field.hideOptions} message={hideNameConfirm ? (field.locationError ?? message) : (field.error ?? message)}
      suggestions={field.suggestions} emptyText={t('tbiNoMatchingBooths')}
      onChange={value => { field.change(value); onChange?.(); }} onChoose={option => { field.choose(option); onChange?.(); }}
      onConfirm={field.confirm} />
    {!hideNameConfirm && displayedName && field.nameChangeUnconfirmed && <div className="task-entry-booth-name-confirm">
      <p><span>{t('tbiExistingCircleName')}</span><strong>{field.existingBoothName}</strong></p>
      <button type="button" className="secondary" disabled={disabled} onClick={() => { field.confirmName(); onChange?.(); }}>{t('tbiConfirmCircleUpdate')}</button>
    </div>}
  </>;
}

