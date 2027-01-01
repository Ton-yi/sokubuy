import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import { normalizeFieldChatBoothCode } from '../lib/field-chat-booths.ts';
import type { FieldMarkCommand } from '../lib/field-mark-commands.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-mark-panel.css';

export type FieldMarkHallOption = { id: string; name: string; venueName?: string };
export type FieldMarkBoothOption = {
  id: string;
  code: string;
  hallId: string;
  mapId: string;
  hasTasks: boolean;
  mapName?: string;
  name?: string;
  aliases?: readonly string[];
};
export type FieldMarkSelection = { kind: 'hall'; hallId: string }
  | { kind: 'booth'; hallId: string; mapId: string; boothId: string; boothCode: string };

type MarkMode = 'direct' | 'chat';
type Props = {
  halls: readonly FieldMarkHallOption[];
  booths: readonly FieldMarkBoothOption[];
  initialHallId?: string;
  initialBoothId?: string;
  commands: readonly FieldMarkCommand[];
  onMark: (target: FieldMarkSelection, mode: MarkMode, command?: FieldMarkCommand) => void;
  busy?: boolean;
  error?: string;
};

const boothCollator = new Intl.Collator('ja', { numeric: true });
const searchText = (value: string) => normalizeFieldChatBoothCode(value).toLowerCase();
const searchCode = (value: string) => searchText(value).replaceAll('-', '');

function resolveBooth(booths: readonly FieldMarkBoothOption[], input: string) {
  const exact = normalizeFieldChatBoothCode(input);
  if (!exact) return undefined;
  const canonical = booths.filter(booth => normalizeFieldChatBoothCode(booth.code) === exact);
  if (canonical.length) return canonical.length === 1 ? canonical[0] : undefined;
  const normalized = searchCode(exact);
  const candidates = booths.filter(booth => [booth.code, ...(booth.aliases ?? [])].some(code => searchCode(code) === normalized));
  return candidates.length === 1 ? candidates[0] : undefined;
}

function FieldMarkAction({ target, label, onMark, busy, command, description }: {
  target: FieldMarkSelection | undefined;
  label: string;
  onMark: Props['onMark'];
  busy?: boolean;
  command?: FieldMarkCommand;
  description: string;
}) {
  const disabled = busy || !target;
  const openChat = () => { if (target) onMark(target, 'chat', command); };
  const gesture = useFieldGesture({ disabled, scope: JSON.stringify([target, command?.id]),
    onSingle: command ? openChat : () => { if (target) onMark(target, 'direct'); },
    onDouble: command ? undefined : openChat, onHold: command ? undefined : openChat });

  return <button type="button" className="primary field-mark-action" disabled={disabled}
    aria-describedby={description} aria-keyshortcuts="Shift+Enter" {...gesture} onKeyDown={event => {
      if (event.key !== 'Enter' || !event.shiftKey) return;
      event.preventDefault();
      if (!event.repeat) openChat();
    }}>{label}</button>;
}

export function FieldMarkCommandPreview({ command, boothCode, hallLabel }: {
  command: FieldMarkCommand; boothCode?: string; hallLabel?: string;
}) {
  const displayCode = useBoothCodeDisplay();
  const { t } = useFieldDeepMessages();
  const previewPrefix = boothCode ? `@@${displayCode(boothCode)} ` : hallLabel ? `@${hallLabel} ` : '';
  return <div className="field-mark-command-preview" role="status" aria-live="polite" aria-label={t('markPreviewAria')}>
    <small>{t('markPreviewHeading')}</small>
    <p>{previewPrefix + command.template}</p>
  </div>;
}

export default function FieldMarkPanel({ halls, booths, initialHallId, initialBoothId, commands, busy, error, onMark }: Props) {
  const displayCode = useBoothCodeDisplay();
  const { t } = useFieldDeepMessages();
  const id = useId();
  const boothInput = useRef<HTMLInputElement>(null);
  const [hallChoice, setHallChoice] = useState<string>();
  const [boothChoice, setBoothChoice] = useState<{ query: string; id?: string }>();
  const [menu, setMenu] = useState<'all' | 'filtered'>();
  const [activeOption, setActiveOption] = useState<string>();
  const [commandId, setCommandId] = useState<string>();
  const command = commands.find(item => item.id === commandId);
  const commandUnavailable = Boolean(commandId && !command);
  const hallId = halls.find(hall => hall.id === (hallChoice ?? initialHallId))?.id ?? halls[0]?.id;
  const hallBooths = useMemo(() => booths.filter(booth => booth.hallId === hallId)
    .sort((first, second) => boothCollator.compare(first.code, second.code)), [booths, hallId]);
  const initialBooth = boothChoice ? undefined : hallBooths.find(booth => booth.id === initialBoothId);
  const query = boothChoice?.query ?? initialBooth?.code ?? '';
  const selectedBooth = initialBooth ?? hallBooths.find(booth => booth.id === boothChoice?.id) ?? resolveBooth(hallBooths, query);
  const hall = halls.find(option => option.id === hallId);
  const hallLabel = hall?.venueName && halls.some(other => other.id !== hall.id && other.name === hall.name)
    ? `${hall.name}（${hall.venueName}）` : hall?.name;
  const matches = useMemo(() => {
    const code = menu === 'filtered' ? searchCode(query) : '';
    const name = menu === 'filtered' ? searchText(query) : '';
    return hallBooths.filter(booth => booth.hasTasks && (!name
      || Boolean(code && [booth.code, ...(booth.aliases ?? [])].some(value => searchCode(value).includes(code)))
      || Boolean(booth.name && searchText(booth.name).includes(name)))).slice(0, 60);
  }, [hallBooths, menu, query]);

  function closeMenu() {
    setMenu(undefined);
    setActiveOption(undefined);
  }

  function selectBooth(booth: FieldMarkBoothOption) {
    setBoothChoice({ query: booth.code, id: booth.id });
    closeMenu();
  }

  function onBoothKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' && menu) {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!menu) setMenu('all');
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const current = matches.findIndex(booth => booth.id === activeOption);
      const index = current === -1 ? direction === 1 ? 0 : matches.length - 1
        : Math.max(0, Math.min(matches.length - 1, current + direction));
      setActiveOption(matches[index]?.id);
    }
    if (event.key === 'Enter' && menu) {
      event.preventDefault();
      const choice = matches.find(booth => booth.id === activeOption) ?? selectedBooth;
      if (choice) selectBooth(choice);
    }
  }

  const activeIndex = menu ? matches.findIndex(booth => booth.id === activeOption) : -1;
  useEffect(() => {
    if (activeIndex >= 0) boothInput.current?.ownerDocument.getElementById(`${id}-option-${activeIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, id]);

  return <div className="field-mark-panel" aria-label={t('markPanelAria')} role="group" aria-busy={busy || undefined} data-field-park-nav="" data-no-swipe>
    <div className="field-mark-row">
      <select aria-label={t('markHallSelectAria')} disabled={busy || !hallId} value={hallId ?? ''} onChange={event => {
        setHallChoice(event.target.value);
        setBoothChoice(undefined);
        closeMenu();
      }}>
        {!hallId && <option value="">{t('markNoHallOption')}</option>}
        {halls.map(hall => <option key={hall.id} value={hall.id}>{hall.name}</option>)}
      </select>
      <FieldMarkAction target={hallId ? { kind: 'hall', hallId } : undefined} label={t('markHallBtn')} onMark={onMark}
        busy={busy || commandUnavailable} command={command} description={`${id}-hint`} />
    </div>
    <div className="field-mark-row">
      <div className="field-mark-booth" data-field-editor-group="" onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) closeMenu();
      }}>
        <div className="field-mark-combobox">
          <input ref={boothInput} type="text" role="combobox" aria-label={t('markBoothInputLabel')} aria-autocomplete="list"
            aria-expanded={Boolean(menu)} aria-controls={`${id}-options`} aria-activedescendant={activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined}
            autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="done" maxLength={81}
            disabled={busy || !hallId} placeholder={t('markBoothInputLabel')} value={query} onKeyDown={onBoothKey}
            onClick={() => { if (!menu) setMenu('all'); }}
            onChange={event => { setBoothChoice({ query: event.target.value }); setActiveOption(undefined); setMenu('filtered'); }} />
          <button type="button" aria-label={menu ? t('markCollapseBoothsAria') : t('markExpandBoothsAria')} aria-expanded={Boolean(menu)}
            aria-controls={`${id}-options`} tabIndex={-1} disabled={busy || !hallId}
            onMouseDown={event => event.preventDefault()} onClick={() => {
              if (menu) { closeMenu(); return; }
              boothInput.current?.focus();
              setMenu('all');
            }}><ChevronDown size={17} aria-hidden="true" /></button>
        </div>
        <ul id={`${id}-options`} className="field-mark-booth-options" role="listbox" aria-label={t('markBoothListAria')} hidden={!menu}>
          {menu && matches.map((booth, index) => <li id={`${id}-option-${index}`} key={booth.id} role="option"
            aria-selected={selectedBooth?.id === booth.id} data-active={activeIndex === index || undefined}
            onMouseDown={event => event.preventDefault()} onClick={() => selectBooth(booth)}>
            <strong>{displayCode(booth.code)}</strong>
            {(booth.name || booth.mapName) && <span>{[booth.name, booth.mapName].filter(Boolean).join(' · ')}</span>}
          </li>)}
        </ul>
        {menu && !matches.length && !selectedBooth && <p className="field-mark-booth-empty" role="status">
          {query ? t('markNoMatchingBooth') : t('markNoTaskBooths')}
        </p>}
      </div>
      <FieldMarkAction target={selectedBooth && { kind: 'booth', hallId: selectedBooth.hallId,
        mapId: selectedBooth.mapId, boothId: selectedBooth.id, boothCode: selectedBooth.code }} label={t('markBoothBtn')} onMark={onMark}
        busy={busy || commandUnavailable} command={command} description={`${id}-hint`} />
    </div>
    <p className="field-mark-hint" id={`${id}-hint`}>{commandUnavailable ? t('markCmdUpdatedHint')
      : command ? t('markCmdSelectedHint') : t('markDefaultHint')}</p>
    {commandUnavailable && <button type="button" className="text-button" onClick={() => setCommandId(undefined)}>{t('markCancelCmdBtn')}</button>}
    {!!commands.length && <div className="field-mark-commands" role="group" aria-label={t('markQuickCmdsLabel')}>
      <span>{t('markQuickCmdsLabel')}</span>
      <div>{commands.map(item => <button key={item.id} type="button" aria-pressed={command?.id === item.id}
        disabled={busy} onClick={() => setCommandId(previous => previous === item.id ? undefined : item.id)}>{item.label}</button>)}</div>
    </div>}
    {command && <FieldMarkCommandPreview command={command} boothCode={selectedBooth?.code} hallLabel={hallLabel} />}
    {error && <p className="field-error" role="alert">{error}</p>}
  </div>;
}
