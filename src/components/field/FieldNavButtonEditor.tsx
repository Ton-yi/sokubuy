import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, Check, RotateCcw } from 'lucide-react';
import type { EventDeferralListConfig } from '../../lib/event-preferences.ts';
import {
  DEFAULT_FIELD_NAV_ICONS, FIELD_NAV_COLOR_KEYS, FIELD_NAV_ICON_KEYS, FIELD_NAV_LABEL_MAX_LENGTH, FIELD_NAV_LONG_PRESS_ACTION_KINDS,
  defaultFieldNavItem, resolveFieldNavLongPressDeferralKey, sanitizeFieldNavLabel,
  type FieldNavItem, type FieldNavLongPressAction, type FieldNavLongPressActionKind, type FieldTab,
} from '../../lib/field-preferences.ts';
import type { SupportedLocale } from '../../i18n/index.ts';
import { fieldTabLabels } from '../../i18n/field.ts';
import { formatDeferralColorLabel, formatDeferralListDisplayName, useFieldV090Messages } from '../../i18n/field-v090-wave1.ts';
import {
  formatFieldNavIconLabel, getFieldV090Wave2Translator, useFieldV090Wave2Messages, type FieldV090Wave2MessageKey,
} from '../../i18n/field-v090-wave2.ts';
import { Button } from '../../ui/Button.tsx';
import { SegmentedControl, SegmentedControlItem } from '../../ui/SegmentedControl.tsx';
import { DeferralIconGlyph } from './DeferralListPills.tsx';
import { FieldNavIcon } from './FieldNavIcon.tsx';
import './deferral-editor.css';
import './field-nav-editor.css';

type Lists = readonly EventDeferralListConfig[];
type PreviewState = 'idle' | 'selected' | 'holding';

/** Everything the editor changes. Order and visibility stay with the list. */
export type FieldNavButtonPatch = Partial<Pick<FieldNavItem, 'icon' | 'color' | 'label' | 'longPress'>>;

export type FieldNavButtonEditorProps = {
  nav: readonly FieldNavItem[];
  tab: FieldTab;
  /** Active deferral lists, the possible targets of a hold. */
  lists: Lists;
  deferralEnabled: boolean;
  /** Applied at once and stored on this device. */
  onChange: (patch: FieldNavButtonPatch) => void;
  /** Switches the active edited button directly from the live bottom-bar preview. */
  onSelectTab?: (tab: FieldTab) => void;
  onClose: () => void;
};

const holdLabels: Record<FieldNavLongPressActionKind, FieldV090Wave2MessageKey> = {
  none: 'navHoldNone',
  'switch-map': 'navHoldSwitchMap',
  'open-deferral': 'navHoldOpenDeferral',
  'reset-filters': 'navHoldResetFilters',
  'mention-focused-booth': 'navHoldMentionBooth',
};
const previewStates = [['idle', 'navPreviewIdle'], ['selected', 'navPreviewSelected'], ['holding', 'navPreviewHolding']] as const;

/** What a hold does, naming the list it opens. A deleted list reads as the one that opens instead. */
export function fieldNavHoldLabel(action: FieldNavLongPressAction, lists: Lists, locale: SupportedLocale): string {
  const t = getFieldV090Wave2Translator(locale);
  const key = resolveFieldNavLongPressDeferralKey(action, lists.map(list => list.id));
  if (key === null) return t(holdLabels[action.kind]);
  return t('navHoldOpenDeferralNamed', {
    name: formatDeferralListDisplayName(lists.find(list => list.id === key) ?? { id: key }, locale),
  });
}

/** Attribute for `deferral-tokens.css`. The theme color has no entry there. */
export function fieldNavColor(color: FieldNavItem['color']): string | undefined {
  return color === 'default' ? undefined : color;
}

/** The real bar with the edited button in the chosen state; tapping any tab switches what is being edited. */
function NavPreview({ nav, tab, label, state, onSelectTab }: {
  nav: readonly FieldNavItem[]; tab: FieldTab; label: string; state: PreviewState; onSelectTab?: (tab: FieldTab) => void;
}) {
  const { locale, t } = useFieldV090Wave2Messages();
  const { t: wave1 } = useFieldV090Messages();
  const tabLabels = fieldTabLabels(locale);
  const items = nav.filter(item => item.visible || item.tab === tab);
  const current = state === 'idle' ? items.find(item => item.tab !== tab)?.tab : tab;
  const interactive = Boolean(onSelectTab);
  return (
    <div
      className="field-nav-preview__bar"
      role={interactive ? 'group' : undefined}
      aria-label={interactive ? wave1('deferralListPreview') : undefined}
      inert={interactive ? undefined : true}
      aria-hidden={interactive ? undefined : true}
      data-interactive={interactive ? '' : undefined}
      style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
    >
      {items.map(item => {
        const displayName = (item.tab === tab ? label : item.label) || tabLabels[item.tab];
        const editing = item.tab === tab;
        return (
          <button key={item.tab} type="button" tabIndex={interactive ? 0 : -1} data-no-swipe=""
            data-deferral-color={fieldNavColor(item.color)}
            data-editing={editing ? '' : undefined}
            aria-current={item.tab === current ? 'page' : undefined}
            aria-pressed={interactive ? editing : undefined}
            aria-label={interactive ? t('navEditorTitle', { name: displayName }) : undefined}
            data-long-pressing={editing && state === 'holding' ? '' : undefined}
            onClick={interactive ? () => { if (!editing) onSelectTab?.(item.tab); } : undefined}>
            <FieldNavIcon tab={item.tab} icon={item.icon} />
            <span>{displayName}</span>
          </button>
        );
      })}
    </div>
  );
}

function AppearanceChoices({ item, onChange }: { item: FieldNavItem; onChange: (patch: FieldNavButtonPatch) => void }) {
  const { locale, t } = useFieldV090Wave2Messages();
  const { t: wave1 } = useFieldV090Messages();
  const group = useId();
  const standard = DEFAULT_FIELD_NAV_ICONS[item.tab];
  const icons = [standard, ...FIELD_NAV_ICON_KEYS.filter(icon => icon !== standard)];
  return (
    <>
      <div role="radiogroup" aria-label={wave1('deferralListIcon')} className="dl-choices">
        <strong>{wave1('deferralListIcon')}</strong>
        {icons.map(icon => {
          const name = formatFieldNavIconLabel(icon, locale);
          const label = icon === standard ? `${name} · ${t('navEditorIconDefault')}` : name;
          return (
            <label key={icon} title={label} data-standard={icon === standard ? '' : undefined}>
              <input type="radio" name={group + '-icon'} value={icon} aria-label={label} checked={item.icon === icon}
                onChange={() => onChange({ icon })} />
              <FieldNavIcon tab={item.tab} icon={icon} size={20} />
              {icon === standard && <small aria-hidden="true">{t('navEditorIconDefault')}</small>}
            </label>
          );
        })}
      </div>
      <div role="radiogroup" aria-label={wave1('deferralListColor')} className="dl-choices dl-colors">
        <strong>{wave1('deferralListColor')}</strong>
        {FIELD_NAV_COLOR_KEYS.map(color => {
          const theme = color === 'default';
          const label = theme ? t('navEditorColorTheme') : formatDeferralColorLabel(color, locale);
          return (
            <label key={color} title={label} data-deferral-color={fieldNavColor(color)} data-theme-color={theme ? '' : undefined}>
              <input type="radio" name={group + '-color'} value={color} aria-label={label} checked={item.color === color}
                onChange={() => onChange({ color })} />
              <span>{item.color === color && <Check size={17} aria-hidden="true" />}</span>
              {theme && <b aria-hidden="true">{label}</b>}
            </label>
          );
        })}
      </div>
    </>
  );
}

function HoldChoices({ item, lists, deferralEnabled, onChange }: Pick<FieldNavButtonEditorProps, 'lists' | 'deferralEnabled' | 'onChange'> & {
  item: FieldNavItem;
}) {
  const { locale, t } = useFieldV090Wave2Messages();
  const id = useId();
  const action = item.longPress;
  const target = resolveFieldNavLongPressDeferralKey(action, lists.map(list => list.id));
  return (
    <section className="field-nav-editor__holds">
      <strong id={id + '-title'}>{t('navEditorHold')}</strong>
      <div role="radiogroup" aria-labelledby={id + '-title'}>
        {FIELD_NAV_LONG_PRESS_ACTION_KINDS.map(kind => (
          <div key={kind} className="field-nav-editor__hold">
            <label>
              <input type="radio" name={id + '-hold'} value={kind} checked={action.kind === kind} onChange={() => onChange({
                longPress: kind === 'open-deferral' ? { kind, listKey: lists[0]?.id ?? 'general' } : { kind },
              })} />
              <span className="dl-radio-mark" aria-hidden="true">{action.kind === kind && <Check size={13} strokeWidth={3} />}</span>
              <span>{t(holdLabels[kind])}</span>
            </label>
            {kind === 'open-deferral' && action.kind === kind && <>
              {!deferralEnabled && <p>{t('navHoldDeferralOff')}</p>}
              {lists.length > 1 && (
                <div role="radiogroup" aria-label={t('navHoldOpenDeferral')} className="field-nav-editor__targets">
                  {lists.map(list => (
                    <label key={list.id} data-deferral-color={list.color}>
                      <input type="radio" name={id + '-target'} value={list.id} checked={target === list.id}
                        onChange={() => onChange({ longPress: { kind: 'open-deferral', listKey: list.id } })} />
                      <DeferralIconGlyph icon={list.icon} size={15} />
                      <span className="dl-clip">{formatDeferralListDisplayName(list, locale)}</span>
                      {target === list.id && <Check size={15} strokeWidth={2.5} aria-hidden="true" />}
                    </label>
                  ))}
                </div>
              )}
            </>}
          </div>
        ))}
      </div>
    </section>
  );
}

/** Counts and cuts by character, so an emoji or a rare kanji is never split. */
function cut(value: string) {
  return Array.from(value).slice(0, FIELD_NAV_LABEL_MAX_LENGTH).join('');
}

/** Edits the look and the hold action of one bottom navigation button. Shown in place of the button list. */
export function FieldNavButtonEditor({ nav, tab, lists, deferralEnabled, onChange, onSelectTab, onClose }: FieldNavButtonEditorProps) {
  const { locale, t } = useFieldV090Wave2Messages();
  const { t: wave1 } = useFieldV090Messages();
  const item = nav.find(row => row.tab === tab) ?? defaultFieldNavItem(tab);
  const standardName = fieldTabLabels(locale)[tab];
  const [draft, setDraft] = useState(item.label);
  const [state, setState] = useState<PreviewState>('selected');
  const composing = useRef(false);
  const backButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const label = sanitizeFieldNavLabel(draft);
  const count = Array.from(draft.trim()).length;
  const silent = item.longPress.kind === 'none';
  const standard = defaultFieldNavItem(tab);
  const isStandard = !label && item.icon === standard.icon && item.color === standard.color
    && JSON.stringify(item.longPress) === JSON.stringify(standard.longPress);

  function commit(value: string) {
    const next = sanitizeFieldNavLabel(value);
    setDraft(next);
    if (next !== item.label) onChange({ label: next });
  }
  const latest = useRef(() => {});
  latest.current = () => { if (label !== item.label) onChange({ label }); };

  // The keyboard stays closed until the name is tapped, so the preview and the icons are in view.
  useEffect(() => { backButton.current?.focus({ preventScroll: true }); }, []);
  // Swiping the sheet away does not blur the field first.
  useEffect(() => () => latest.current(), []);

  function reset() {
    setDraft('');
    onChange({ label: '', icon: standard.icon, color: standard.color, longPress: standard.longPress });
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  }

  return (
    <div className="field-nav-editor" role="group" aria-labelledby={id + '-title'} onKeyDown={handleKey}>
      <header className="field-nav-editor__head">
        <Button ref={backButton} size="icon" variant="ghost" data-no-swipe="" aria-label={t('navEditorBackAria')} onClick={onClose}>
          <ArrowLeft size={20} aria-hidden="true" />
        </Button>
        <h3 id={id + '-title'}>{t('navEditorTitle', { name: item.label || standardName })}</h3>
      </header>
      <div className="field-nav-preview">
        <NavPreview nav={nav} tab={tab} label={label} state={silent && state === 'holding' ? 'selected' : state}
          onSelectTab={onSelectTab ? next => {
            if (next === tab) return;
            latest.current();
            onSelectTab(next);
          } : undefined} />
        <SegmentedControl<PreviewState> value={silent && state === 'holding' ? 'selected' : state} onValueChange={setState}
          size="sm" scene="expressive" fullWidth aria-label={wave1('deferralListPreview')}>
          {previewStates.map(([value, key]) => (
            <SegmentedControlItem key={value} value={value} disabled={silent && value === 'holding'}>{t(key)}</SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      <div className="field-nav-editor__card">
        <div className="field-nav-editor__name">
          <label className="dl-name" htmlFor={id + '-label'}>
            {t('navEditorLabel')}
            <span className="ui-num" aria-label={t('navEditorLabelCountAria', { count })}>{count}/{FIELD_NAV_LABEL_MAX_LENGTH}</span>
          </label>
          {/* No `maxLength`: it would cut text that an input method is still composing. */}
          <input id={id + '-label'} className="dl-input" value={draft} placeholder={standardName} autoComplete="off" enterKeyHint="done"
            aria-describedby={id + '-hint'}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={event => { composing.current = false; commit(event.currentTarget.value); }}
            onChange={event => setDraft(composing.current ? event.currentTarget.value : cut(event.currentTarget.value))}
            onBlur={event => commit(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.currentTarget.blur();
            }} />
          <p id={id + '-hint'}>{t('navEditorLabelHint')}</p>
        </div>
        <AppearanceChoices item={item} onChange={onChange} />
      </div>
      <div className="field-nav-editor__card">
        <HoldChoices item={item} lists={lists} deferralEnabled={deferralEnabled} onChange={onChange} />
      </div>
      <footer className="field-nav-editor__foot">
        <Button size="lg" disabled={isStandard} onClick={reset}><RotateCcw size={16} aria-hidden="true" />{t('navEditorReset')}</Button>
        <Button size="lg" variant="primary" onClick={onClose}>{wave1('boothFilterDone')}</Button>
      </footer>
    </div>
  );
}
