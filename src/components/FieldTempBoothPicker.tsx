import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Check, X } from 'lucide-react';
import type { BoothUnit, NumberingRule } from '../domain/types.ts';
import type { FieldJoinedBooth } from '../lib/field-joined-booths.ts';
import { observeSoftKeyboardDismiss } from '../lib/field-search-keyboard.ts';
import { buildFieldTempEntryBooths, computeMobileBoothDockMetrics, resolveFieldTempBoothSearch, type FieldTempBoothOption } from '../lib/field-temp-booth-picker.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';

export type FieldTempBoothPickerProps = {
  id?: string; hallName: string; units: readonly BoothUnit[]; joinedBooths: ReadonlyMap<string, FieldJoinedBooth>;
  numbering?: NumberingRule; boothMetaIndex?: ReadonlyMap<string, { boothName?: string | null }>;
  value: string; disabled?: boolean; required?: boolean;
  onChange: (boothId: string, option?: FieldTempBoothOption) => void;
};

type DockPhase = 'idle' | 'entering' | 'open' | 'closing';

const MOBILE_QUERY = '(max-width: 767px)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const DOCK_CLOSE_MS = 220;
const DOCK_VARS = ['--booth-dock-top', '--booth-dock-height', '--booth-dock-from-y', '--booth-dock-inset-x', '--booth-dock-inset-end'];

function mediaMatches(query: string) {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
}

/** Top edge of the box `position: fixed` resolves against (a transformed/contained ancestor captures it). */
function fixedContainingBlockTop(element: HTMLElement): number {
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    const captures = style.transform !== 'none' || style.filter !== 'none' || style.perspective !== 'none'
      || /paint|layout|strict|content/.test(style.contain || '')
      || /transform|filter|perspective/.test(style.willChange || '')
      || (style.getPropertyValue('backdrop-filter') || 'none') !== 'none'
      || /size/.test(style.getPropertyValue('container-type') || '');
    if (captures) return node.getBoundingClientRect().top + node.clientTop - node.scrollTop;
  }
  return 0;
}

export default function FieldTempBoothPicker({
  id, hallName, units, joinedBooths, numbering, boothMetaIndex, value, disabled, required, onChange,
}: FieldTempBoothPickerProps) {
  const displayCode = useBoothCodeDisplay();
  const { locale, t } = useFieldDeepMessages(), autoId = useId();
  const inputId = id ?? `${autoId}-booth`;
  const listId = `${autoId}-booth-list`;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const originDeltaRef = useRef(0);
  // Latest booth id this picker emitted (or received), so an echoed `value` keeps the typed draft.
  const emittedRef = useRef(value);
  // Committed booth when the current open/edit session began; Escape restores it.
  const previousValidRef = useRef(value);
  // Mirrors `draft` synchronously: `blur()` fires `onBlur` before React re-renders the new draft.
  const draftRef = useRef<string | null>(null);
  const [draft, setDraftState] = useState<string | null>(null);
  const setDraft = useCallback((next: string | null) => { draftRef.current = next; setDraftState(next); }, []);
  const [listOpen, setListOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [hasEdited, setHasEdited] = useState(false);
  const [dockPhase, setDockPhase] = useState<DockPhase>('idle');
  const dockPhaseRef = useRef<DockPhase>(dockPhase);
  dockPhaseRef.current = dockPhase;
  const [placeholderHeight, setPlaceholderHeight] = useState(0);

  const entryBooths = useMemo(() => buildFieldTempEntryBooths(units, joinedBooths, boothMetaIndex), [units, joinedBooths, boothMetaIndex]);
  // Only canonical selectable IDs: a joined booth's halves are never selectable on their own.
  const optionById = useMemo(() => {
    const byId = new Map<string, FieldTempBoothOption>();
    for (const booth of entryBooths) {
      const joined = booth.joinedBooth;
      if (!joined?.hasTasks) {
        byId.set(booth.id, { id: booth.id, code: booth.code, isJoined: false, boothName: booth.boothName ?? null });
      } else if (!byId.has(joined.id)) {
        byId.set(joined.id, {
          id: joined.id, code: joined.code, isJoined: true, boothName: joined.boothName ?? null, halfCodes: joined.boothCodes,
        });
      }
    }
    return byId;
  }, [entryBooths]);

  const selected = value ? optionById.get(value) : undefined;
  const closing = dockPhase === 'closing';
  const docked = dockPhase === 'entering' || dockPhase === 'open';
  const dockActive = dockPhase !== 'idle';
  const showList = dockActive || listOpen;
  const query = draft ?? '';
  const liveResult = useMemo(
    () => (showList && !closing ? resolveFieldTempBoothSearch(entryBooths, query, numbering, 80) : undefined),
    [showList, closing, entryBooths, query, numbering],
  );
  // Freeze the candidates while the dock fades out instead of repopulating the full list.
  const frozenResultRef = useRef(liveResult);
  if (!closing) frozenResultRef.current = liveResult;
  const result = closing ? frozenResultRef.current : liveResult;
  const options = result?.options ?? [];
  const activeIndex = options.length && active >= 0 ? Math.min(active, options.length - 1) : -1;
  const displayValue = draft ?? selected?.code ?? '';
  const invalidText = !selected && Boolean(draft?.trim());

  // An external value change (initial booth code, AI apply, stale refresh) shows the committed code.
  useEffect(() => {
    if (value !== emittedRef.current) setDraft(null);
    emittedRef.current = value;
  }, [value, setDraft]);

  useEffect(() => {
    inputRef.current?.setCustomValidity(invalidText ? t('tempPickerInvalidCode') : required && !selected ? t('tempPickerRequired') : '');
  }, [invalidText, required, selected, t]);

  const emit = (boothId: string, option?: FieldTempBoothOption) => {
    if (boothId === emittedRef.current) return;
    emittedRef.current = boothId;
    onChange(boothId, option);
  };

  const syncDock = useCallback(() => {
    const stage = stageRef.current, wrapper = wrapperRef.current;
    if (!stage || !wrapper) return;
    const vv = window.visualViewport;
    const viewport = vv ? { offsetTop: vv.offsetTop, height: vv.height } : { offsetTop: 0, height: window.innerHeight };
    const wrapperRect = wrapper.getBoundingClientRect(), stageRect = stage.getBoundingClientRect();
    const originTop = wrapperRect.top + originDeltaRef.current;
    const containerTop = fixedContainingBlockTop(stage);
    // Clip to the sheet backdrop so the last candidate never sits under the bottom nav.
    const clipBottom = stage.closest('.field-backdrop')?.getBoundingClientRect().bottom ?? window.innerHeight;
    const containerBottom = Math.min(window.innerHeight, clipBottom);
    const metrics = computeMobileBoothDockMetrics(viewport, containerTop, originTop, containerBottom);
    const height = Math.min(metrics.height, Math.max(0, Math.round(containerBottom - containerTop - metrics.top)));
    stage.style.setProperty('--booth-dock-top', `${metrics.top}px`);
    stage.style.setProperty('--booth-dock-height', `${height}px`);
    stage.style.setProperty('--booth-dock-from-y', `${metrics.fromOffsetY}px`);
    // The fixed stage spans its containing block; inset the docked input onto the idle input's live columns.
    stage.style.setProperty('--booth-dock-inset-x', `${Math.max(10, Math.round(wrapperRect.left - stageRect.left))}px`);
    stage.style.setProperty('--booth-dock-inset-end', `${Math.max(10, Math.round(stageRect.right - wrapperRect.right))}px`);
  }, []);

  const retractMobileDock = useCallback((blur = true) => {
    setDockPhase(phase => (phase === 'idle' ? phase : 'closing'));
    setListOpen(false);
    if (blur) inputRef.current?.blur();
  }, []);

  const openDock = () => {
    const wrapper = wrapperRef.current, stage = stageRef.current;
    if (!wrapper || !stage || !mediaMatches(MOBILE_QUERY)) return;
    if (dockPhase === 'idle') {
      const wrapperRect = wrapper.getBoundingClientRect();
      originDeltaRef.current = stage.getBoundingClientRect().top - wrapperRect.top;
      setPlaceholderHeight(wrapperRect.height);
    }
    if (dockPhase === 'idle' || dockPhase === 'closing') setDockPhase('entering');
  };

  // Phase machine: measure before paint, glide in once the start frame is painted, settle after the exit glide.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (dockPhase === 'idle') {
      for (const name of DOCK_VARS) stage?.style.removeProperty(name);
      return undefined;
    }
    syncDock();
    if (dockPhase === 'entering') {
      void stage?.offsetHeight; // commit the start offset; two frames so mobile Safari/Chrome paint it first
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setDockPhase(phase => (phase === 'entering' ? 'open' : phase)));
      });
      return () => cancelAnimationFrame(frame);
    }
    if (dockPhase === 'closing') {
      const delay = mediaMatches(REDUCED_MOTION_QUERY) ? 0 : DOCK_CLOSE_MS;
      const timer = window.setTimeout(() => setDockPhase(phase => (phase === 'closing' ? 'idle' : phase)), delay);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [dockPhase, syncDock]);

  useEffect(() => {
    if (!dockActive) return undefined;
    const vv = window.visualViewport;
    const targets: [EventTarget | null, string][] = [[vv, 'resize'], [vv, 'scroll'], [window, 'resize']];
    for (const [target, type] of targets) target?.addEventListener(type, syncDock);
    return () => { for (const [target, type] of targets) target?.removeEventListener(type, syncDock); };
  }, [dockActive, syncDock]);

  // Android can hide the keyboard without blurring the input; retract on the viewport rebound.
  useEffect(() => {
    if (!docked) return undefined;
    return observeSoftKeyboardDismiss(() => document.activeElement === inputRef.current, () => retractMobileDock());
  }, [docked, retractMobileDock]);

  useEffect(() => { if (disabled) retractMobileDock(); }, [disabled, retractMobileDock]);

  const resetSession = () => { setHasEdited(false); setActive(-1); };
  const beginSession = () => { previousValidRef.current = emittedRef.current; resetSession(); };
  const close = (blur = true) => {
    resetSession();
    if (dockPhaseRef.current !== 'idle') retractMobileDock(blur);
    else setListOpen(false);
  };

  const restorePrevious = () => {
    setDraft(null);
    const previous = previousValidRef.current;
    emit(optionById.has(previous) ? previous : '', optionById.get(previous));
  };

  const commit = (option: FieldTempBoothOption) => {
    if (dockPhaseRef.current === 'closing') return;
    setDraft(null);
    previousValidRef.current = option.id;
    emit(option.id, option);
    close();
  };

  const onClear = () => {
    if (docked) {
      // Collapse smoothly: an untouched selection stays, an edited query rolls back.
      if (hasEdited) restorePrevious();
      else setDraft(null);
      close();
      return;
    }
    setDraft(null);
    previousValidRef.current = '';
    emit('');
    resetSession();
    if (!mediaMatches(MOBILE_QUERY)) {
      inputRef.current?.focus();
      setListOpen(true);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const composing = event.nativeEvent.isComposing || event.keyCode === 229;
    if (composing) {
      // Let the IME cancel its composition without closing the surrounding sheet.
      if (event.key === 'Escape') event.stopPropagation();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!showList) { beginSession(); setListOpen(true); setActive(0); return; }
      const last = Math.max(0, options.length - 1);
      const next = event.key === 'ArrowDown' ? Math.min(activeIndex + 1, last) : Math.max(activeIndex - 1, 0);
      setActive(next);
      document.getElementById(`${listId}-${next}`)?.scrollIntoView?.({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      if (!showList && draft === null) return;
      event.preventDefault();
      // Reopened without typing or arrowing: keep the committed booth and just close.
      if (!hasEdited && activeIndex < 0 && selected) { setDraft(null); close(); return; }
      const pick = (activeIndex >= 0 ? options[activeIndex] : undefined) ?? result?.exactMatch;
      if (pick) commit(pick);
    } else if (event.key === 'Escape' && (showList || draft !== null)) {
      event.preventDefault();
      event.stopPropagation();
      restorePrevious();
      close();
    }
  };

  const onBlur = () => {
    const pending = draftRef.current;
    if (pending !== null) {
      const exact = pending.trim() ? resolveFieldTempBoothSearch(entryBooths, pending, numbering, 1).exactMatch : undefined;
      if (exact) emit(exact.id, exact);
      // Unmatched text stays visible with an empty value, so native validation blocks submit.
      if (exact || !pending.trim()) setDraft(null);
    }
    close(false);
  };

  const showClear = !disabled && (dockActive || displayValue !== '');
  const dockAttrs = dockActive ? { 'data-docked': 'true', 'data-purchase-lift': '', 'data-no-swipe': '' } : {};

  return (
    <div ref={wrapperRef} className="field-temp-booth-picker" data-dock-phase={dockPhase} data-field-park-nav=""
      style={dockActive ? { minHeight: placeholderHeight } : undefined}>
      <div className="field-temp-booth-picker__label">
        <label htmlFor={inputId}>{t('tempPickerBoothHall', { hall: hallName })}</label>
        {selected?.isJoined && <span className="field-temp-booth-picker__tag">{t('tempPickerJoinedTag')}</span>}
        {selected?.boothName && <span className="field-temp-booth-picker__pill" title={selected.boothName}>{selected.boothName}</span>}
      </div>
      <div ref={stageRef} className="field-temp-booth-picker__stage" data-dock-phase={dockPhase} inert={closing} {...dockAttrs}
        onClick={event => { if (event.target === event.currentTarget && docked) close(); }}>
        <div className="field-temp-booth-picker__panel">
          <div className="field-temp-booth-picker__row">
            <input
              ref={inputRef} id={inputId} type="text" role="combobox"
              aria-autocomplete="list" aria-expanded={showList} aria-controls={listId}
              aria-activedescendant={showList && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
              aria-required={required || undefined} aria-invalid={invalidText || undefined}
              required={required} disabled={disabled} value={displayValue} placeholder={t('tempPickerPlaceholder')}
              autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="done"
              onFocus={event => { event.currentTarget.select(); beginSession(); setListOpen(true); openDock(); }}
              onPointerDown={() => {
                if (document.activeElement !== inputRef.current) return;
                if (!showList) beginSession();
                setListOpen(true); openDock();
              }}
              onChange={event => {
                const text = event.target.value;
                setDraft(text); setHasEdited(true); setActive(0); setListOpen(true);
                // Editing away from the committed code invalidates it immediately.
                if (emittedRef.current && text.trim() !== selected?.code) emit('');
              }}
              onKeyDown={onKeyDown}
              onBlur={onBlur}
            />
            {showClear && (
              <button type="button" className="field-temp-booth-picker__clear" aria-label={docked ? t('tempPickerCollapseAria') : t('tempPickerClearAria')}
                onMouseDown={event => event.preventDefault()} onClick={onClear}>
                <X size={16} aria-hidden="true" />
              </button>
            )}
          </div>
          {showList && (
            <div className="field-temp-booth-picker__popup">
              {result?.hint && <p className="field-temp-booth-picker__hint" role="status">{locale === 'zh-CN' ? result.hint : t('tempPickerUnjoinedHint')}</p>}
              <ul id={listId} className="field-temp-booth-picker__list" role="listbox" aria-label={t('tempPickerListAria', { hall: hallName })} inert={closing}>
                {options.length === 0 && <li className="field-temp-booth-picker__empty" role="presentation">{t('tempPickerEmpty')}</li>}
                {options.map((option, index) => (
                  <li
                    key={option.id} id={`${listId}-${index}`} role="option" aria-selected={option.id === value}
                    className="field-temp-booth-picker__option"
                    data-active={index === activeIndex ? '' : undefined}
                    data-selected={option.id === value ? '' : undefined}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => commit(option)}
                  >
                    <span className="field-temp-booth-picker__code">{displayCode(option.code)}</span>
                    {option.isJoined && <span className="field-temp-booth-picker__tag">{t('tempPickerJoinedTag')}</span>}
                    <span className="field-temp-booth-picker__name">{option.boothName ?? ''}</span>
                    {option.id === value && <Check className="field-temp-booth-picker__check" size={15} aria-hidden="true" />}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
