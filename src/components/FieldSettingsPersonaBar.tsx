import { useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { Check, RotateCcw, Search, Undo2, X } from 'lucide-react';
import { useFieldMessages } from '../i18n/field.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import { defaultFieldPreferences, type FieldPreferencesValue } from '../lib/field-preferences.ts';
import {
  applyFieldSettingsPersona,
  detectFieldSettingsPersona,
  diffFieldSettingsFromDefault,
  FIELD_SETTINGS_PERSONAS,
  filterFieldSettingsSearch,
  type FieldSettingsPersonaId,
} from '../lib/field-settings-persona.ts';
import type { FieldSettingsProps } from './FieldSettingsPrimitives.tsx';

type PersonaBarCopy = Record<'bar' | 'search' | 'placeholder' | 'clear' | 'none' | 'heading' | 'note'
  | 'reset' | 'resetTitle' | 'restored' | 'undo', string> & {
  found: (count: number) => string;
  customized: (count: number) => string;
  applied: (name: string) => string;
  personas: Record<FieldSettingsPersonaId, { title: string; benefit: string }>;
};

const COPY: Readonly<Record<SupportedLocale, PersonaBarCopy>> = {
  'zh-CN': {
    bar: '设置搜索与手感预设',
    search: '搜索设置',
    placeholder: '搜索设置，如「侧滑」「缩放」',
    clear: '清除搜索',
    found: count => `找到 ${count} 处相关设置`,
    none: '没有匹配的设置。换个词试试，例如「侧滑」「聊天室」「预载」。',
    heading: '手感预设',
    note: '同时套用到待办与滞后列表，之后仍可逐项微调。',
    customized: count => `已自订 ${count} 项`,
    reset: '恢复默认',
    resetTitle: '恢复现场偏好的默认值；路线样式与标记指令不受影响',
    applied: name => `已换成「${name}」`,
    restored: '已恢复默认',
    undo: '撤销',
    personas: {
      balanced: { title: '均衡标准（推荐）', benefit: '品书缩略图，抽屉停三档，左滑滞后' },
      sprint: { title: '单手极速冲刺', benefit: '紧凑卡片，右侧单击完成、双击无货' },
      'catalog-focus': { title: '大图品书对照', benefit: '高卡片配品书图，点图直接看大图' },
    },
  },
  ja: {
    bar: '設定の検索と操作プリセット',
    search: '設定を検索',
    placeholder: '設定を検索（例：スワイプ、ズーム）',
    clear: '検索をクリア',
    found: count => `${count}件の設定が見つかりました`,
    none: '一致する設定がありません。「スワイプ」「チャット」「通知」などでお試しください。',
    heading: 'プリセット',
    note: 'ToDoと後回しの両方に適用。あとから個別に調整できます。',
    customized: count => `カスタム ${count}件`,
    reset: 'デフォルトに戻す',
    resetTitle: '現場設定をデフォルトに戻します。ルートスタイルとマークの定型コマンドは変わりません',
    applied: name => `「${name}」に切り替えました`,
    restored: 'デフォルトに戻しました',
    undo: '元に戻す',
    personas: {
      balanced: { title: 'バランス標準（推奨）', benefit: 'お品書き画像と3段階シート、左スワイプで後回し' },
      sprint: { title: '片手スピード重視', benefit: '小さめカード。右側タップで完了、ダブルで完売' },
      'catalog-focus': { title: 'お品書き大画像', benefit: '大きめカード。画像タップですぐ拡大' },
    },
  },
  en: {
    bar: 'Settings search and presets',
    search: 'Search settings',
    placeholder: 'Search settings, e.g. swipe, zoom',
    clear: 'Clear search',
    found: count => count === 1 ? '1 setting found' : `${count} settings found`,
    none: 'No matching settings. Try “swipe”, “chat”, or “sync”.',
    heading: 'Hand feel',
    note: 'Applies to your to-do and deferred lists. Tweak anything afterwards.',
    customized: count => `${count} customized`,
    reset: 'Reset to defaults',
    resetTitle: 'Resets field preferences. Route style and quick mark commands stay as they are',
    applied: name => `Switched to ${name}`,
    restored: 'Defaults restored',
    undo: 'Undo',
    personas: {
      balanced: { title: 'Balanced (Recommended)', benefit: 'Menu thumbnails, 3-step sheet, swipe left to defer' },
      sprint: { title: 'One-Hand Sprint', benefit: 'Compact cards. Right side: tap done, double-tap sold out' },
      'catalog-focus': { title: 'Catalog Big-Thumb', benefit: 'Tall cards. Tap the menu image to view it full size' },
    },
  },
};

type SchematicPart = 'card' | 'line' | 'art' | 'ring' | 'mark' | 'glyph';
/** Rounded rects as [part, x, y, width, height, radius] on a 56 × 44 board; colors come from the stylesheet. */
const SCHEMATICS: Record<FieldSettingsPersonaId, readonly (readonly [SchematicPart, number, number, number, number, number])[]> = {
  // One standard card above a drawer parked on the middle of three stops.
  balanced: [
    ['card', 1, 1, 54, 23, 4], ['ring', 5, 9, 7, 7, 3.5], ['line', 16, 7.5, 17, 3, 1.5], ['line', 16, 14, 11, 3, 1.5],
    ['art', 38, 4.5, 13, 16, 2.5], ['card', 1, 29, 54, 14, 4], ['line', 14, 34.5, 8, 3, 1.5], ['mark', 24, 34.5, 8, 3, 1.5],
    ['line', 34, 34.5, 8, 3, 1.5],
  ],
  // Three compact rows with the checkbox under the right thumb, the first one already done.
  sprint: [
    ['card', 1, 1, 54, 12, 3.5], ['art', 4, 3.5, 7, 7, 1.5], ['line', 15, 5.5, 19, 3, 1.5], ['mark', 44, 3, 8, 8, 4],
    ['card', 1, 16, 54, 12, 3.5], ['art', 4, 18.5, 7, 7, 1.5], ['line', 15, 20.5, 15, 3, 1.5], ['ring', 44, 18, 8, 8, 4],
    ['card', 1, 31, 54, 12, 3.5], ['art', 4, 33.5, 7, 7, 1.5], ['line', 15, 35.5, 21, 3, 1.5], ['ring', 44, 33, 8, 8, 4],
  ],
  // One tall card dominated by its catalog cover.
  'catalog-focus': [
    ['card', 1, 1, 54, 42, 5], ['line', 6, 8, 15, 3, 1.5], ['line', 6, 14.5, 10, 3, 1.5], ['ring', 6, 30, 8, 8, 4],
    ['art', 27, 5, 24, 34, 3], ['glyph', 34, 11, 10, 10, 5], ['glyph', 31, 25, 16, 9, 4],
  ],
};

function PersonaSchematic({ id }: { id: FieldSettingsPersonaId }) {
  return <svg className="field-settings-persona-art" viewBox="0 0 56 44" aria-hidden="true" focusable="false">
    {SCHEMATICS[id].map(([part, x, y, width, height, rx], index) =>
      <rect key={index} data-part={part} x={x} y={y} width={width} height={height} rx={rx} />)}
  </svg>;
}

type BulkChange = { previous: FieldPreferencesValue; applied: FieldPreferencesValue; persona: FieldSettingsPersonaId | null };

/** Top of the settings overview: instant search, the customized count with one-tap reset, and three hand-feel personas. */
export function FieldSettingsPersonaBar({ preferences, onChange, matches, onSearch }: Pick<FieldSettingsProps, 'preferences' | 'onChange'> & {
  /** Setting ids hit by the current search; `null` while nothing is searched. */
  matches: ReadonlySet<string> | null;
  onSearch: (next: ReadonlySet<string> | null) => void;
}) {
  const { locale } = useFieldMessages();
  const copy = COPY[locale];
  const [draft, setDraft] = useState('');
  const [bulk, setBulk] = useState<BulkChange | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeId = useMemo(() => detectFieldSettingsPersona(preferences), [preferences]);
  const { customizedCount } = useMemo(() => diffFieldSettingsFromDefault(preferences), [preferences]);
  // Any later edit produces a new preferences object, so a stale undo can never overwrite it.
  const undoable = bulk !== null && bulk.applied === preferences ? bulk : null;

  function search(value: string) {
    onSearch(value.trim() ? filterFieldSettingsSearch(value, locale) : null);
  }
  function handleSearchChange(event: ChangeEvent<HTMLInputElement>) {
    const { value } = event.currentTarget;
    setDraft(value);
    // Half-typed pinyin / kana would flash "no matches"; composition end runs the search instead.
    if (!(event.nativeEvent as InputEvent).isComposing) search(value);
  }
  function clearSearch() {
    setDraft('');
    onSearch(null);
    inputRef.current?.focus({ preventScroll: true });
  }
  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') event.currentTarget.blur();
    else if (event.key === 'Escape' && draft) {
      // Keep Escape from also closing the settings sheet.
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
    }
  }

  function applyPersona(id: FieldSettingsPersonaId) {
    if (id === activeId) return;
    const applied = applyFieldSettingsPersona(preferences, id);
    setBulk({ previous: preferences, applied, persona: id });
    onChange(applied);
  }
  function resetAll() {
    const applied = defaultFieldPreferences();
    setBulk({ previous: preferences, applied, persona: null });
    onChange(applied);
    rootRef.current?.focus({ preventScroll: true });
  }
  function undoBulk() {
    if (!undoable) return;
    onChange(undoable.previous);
    setBulk(null);
    rootRef.current?.focus({ preventScroll: true });
  }

  return <section ref={rootRef} tabIndex={-1} className="field-settings-persona-bar" aria-label={copy.bar}>
    <div className="field-settings-search" role="search">
      <Search size={17} aria-hidden="true" />
      <input ref={inputRef} type="search" className="field-settings-search-input" value={draft}
        aria-label={copy.search} placeholder={copy.placeholder} autoComplete="off" spellCheck={false} enterKeyHint="search"
        onChange={handleSearchChange} onCompositionEnd={event => search(event.currentTarget.value)}
        onKeyDown={handleSearchKeyDown} />
      {draft && <button type="button" className="field-settings-search-clear" aria-label={copy.clear} onClick={clearSearch}>
        <X size={16} strokeWidth={2.5} aria-hidden="true" />
      </button>}
    </div>
    <p className="field-settings-search-status" role="status" data-empty={matches?.size === 0 ? '' : undefined}>
      {matches && (matches.size > 0 ? copy.found(matches.size) : copy.none)}
    </p>
    {(matches === null || matches.has('quick-adjust')) && <>
      {/* Fixed-height rows: the count and the undo line never push the cards away from the thumb. */}
      <div className="field-settings-persona-head">
        <span className="field-settings-label">{copy.heading}</span>
        {customizedCount > 0 && <>
          <span className="field-settings-custom-pill">
            <span className="field-settings-custom-dot" data-customized="true" aria-hidden="true" />
            {copy.customized(customizedCount)}
          </span>
          <button type="button" className="field-settings-bulk-action" data-settings-reset-all="" title={copy.resetTitle} onClick={resetAll}>
            <RotateCcw size={13} strokeWidth={2.25} aria-hidden="true" />{copy.reset}
          </button>
        </>}
      </div>
      <div className="field-settings-personas" role="group" aria-label={copy.heading}>
        {FIELD_SETTINGS_PERSONAS.map(({ id }) => <button key={id} type="button" className="field-settings-persona"
          data-settings-persona={id} aria-pressed={activeId === id} onClick={() => applyPersona(id)}>
          <PersonaSchematic id={id} />
          <span className="field-settings-persona-text">
            <strong>{copy.personas[id].title}</strong>
            <small>{copy.personas[id].benefit}</small>
          </span>
          <span className="field-settings-persona-check" aria-hidden="true">
            {activeId === id && <Check size={14} strokeWidth={3} />}
          </span>
        </button>)}
      </div>
      <div className="field-settings-persona-note" data-undoable={undoable ? '' : undefined}>
        <span role="status">{undoable
          ? undoable.persona ? copy.applied(copy.personas[undoable.persona].title) : copy.restored
          : copy.note}</span>
        {undoable && <button type="button" className="field-settings-bulk-action" data-settings-undo="" onClick={undoBulk}>
          <Undo2 size={13} strokeWidth={2.25} aria-hidden="true" />{copy.undo}
        </button>}
      </div>
    </>}
  </section>;
}
