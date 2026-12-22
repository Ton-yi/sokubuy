import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { BookmarkPlus, Check, ChevronDown, Grid2X2, Trash2, X } from 'lucide-react';
import type { SplitNumbering } from '../domain/types.ts';
import { compareMapPrefixes, normalizeMapPrefix } from '../domain/map-order.ts';
import SplitTypePicker from './SplitTypePicker.tsx';
import { operationId } from '../lib/id.ts';
import { deleteMapDrawPreset, loadMapDrawPresets, saveMapDrawPreset, validDrawPreset, type DrawPreset, type SavedDrawPreset } from '../lib/map-draw-presets.ts';
export { validDrawPreset, type DrawPreset } from '../lib/map-draw-presets.ts';
import { mapsCellShapeLabel, useMapsMessages } from '../i18n/maps.ts';
import './map-draw-preset.css';

type SavedPreset = SavedDrawPreset;
type Props = { value: DrawPreset; splitNumbering?: SplitNumbering; onChange: (value: DrawPreset) => void; prefixes?: readonly string[]; client?: SupabaseClient; userId?: string; onOpenMatrix?: () => void };
const activeKey = 'stallrun.map-editor.draw-preset';
const profilesKey = 'stallrun.map-editor.draw-profiles';
export const defaultDrawPreset: DrawPreset = { prefix: 'A', shape: 'single', width: .06, height: .06 };

export function readPreferredDrawPreset(): DrawPreset {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(activeKey) ?? 'null');
    if (validDrawPreset(value)) return value;
  } catch { /* A missing preference uses the default. */ }
  return { ...defaultDrawPreset };
}

export function savePreferredDrawPreset(value: DrawPreset) {
  if (!validDrawPreset(value)) return;
  try { window.localStorage.setItem(activeKey, JSON.stringify(value)); } catch { /* Drawing still works without preference storage. */ }
}

function readProfiles(): SavedPreset[] {
  try {
    const values: unknown = JSON.parse(window.localStorage.getItem(profilesKey) ?? '[]');
    if (Array.isArray(values)) return values.filter((row): row is SavedPreset => row && typeof row.id === 'string' &&
      typeof row.name === 'string' && row.name.trim() && validDrawPreset(row.value)).slice(0, 20);
  } catch { /* Ignore malformed preferences. */ }
  return [];
}

export default function MapDrawPreset({ value, splitNumbering, onChange, prefixes = [], client, userId, onOpenMatrix }: Props) {
  const { t } = useMapsMessages();
  const listId = useId();
  const prefixField = useRef<HTMLDivElement>(null);
  const prefixInput = useRef<HTMLInputElement>(null);
  const [prefixOpen, setPrefixOpen] = useState(false);
  const [activePrefix, setActivePrefix] = useState(-1);
  const prefixOptions = useMemo(() => [...new Set(prefixes.map(normalizeMapPrefix).filter(Boolean))].sort(compareMapPrefixes), [prefixes]);
  const canonicalPrefix = normalizeMapPrefix(value.prefix);
  useEffect(() => {
    if (!prefixOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !prefixField.current?.contains(event.target)) setPrefixOpen(false);
    };
    window.addEventListener('pointerdown', closeOutside);
    return () => window.removeEventListener('pointerdown', closeOutside);
  }, [prefixOpen]);
  useEffect(() => {
    if (activePrefix >= prefixOptions.length) setActivePrefix(prefixOptions.length - 1);
  }, [activePrefix, prefixOptions.length]);
  useEffect(() => {
    if (prefixOpen && activePrefix >= 0) document.getElementById(`${listId}-option-${activePrefix}`)?.scrollIntoView({ block: 'nearest' });
  }, [activePrefix, listId, prefixOpen]);

  function showPrefixes() {
    setPrefixOpen(true);
    const index = prefixOptions.indexOf(canonicalPrefix);
    setActivePrefix(index);
  }
  function choosePrefix(prefix: string) {
    onChange({ ...value, prefix });
    setPrefixOpen(false);
    prefixInput.current?.focus({ preventScroll: true });
  }
  const scope = useMemo(() => ({ client, userId, cloud: client !== undefined || userId !== undefined }), [client, userId]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [profileState, setProfileState] = useState<{ scope: typeof scope; rows: SavedPreset[]; status: 'loading' | 'ready' | 'error' }>(() => ({ scope, rows: scope.cloud ? [] : readProfiles(), status: scope.cloud ? 'loading' : 'ready' }));
  const profiles = profileState.scope === scope ? profileState.rows : [];
  const ready = profileState.scope === scope && profileState.status === 'ready';
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const mounted = useRef(true);
  const mutation = useRef<AbortController | null>(null);
  const saveAttempt = useRef<{ name: string; id: string } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; mutation.current?.abort(); }; }, []);
  const [name, setName] = useState('');
  const [naming, setNaming] = useState(false);
  const [storageError, setStorageError] = useState('');
  useEffect(() => { setName(''); setNaming(false); }, [scope]);
  useEffect(() => {
    const request = new AbortController();
    mutation.current?.abort();
    setBusy(false); setStorageError(''); setNotice(''); saveAttempt.current = null;
    if (!scope.cloud) {
      setProfileState({ scope, rows: readProfiles(), status: 'ready' });
    } else if (!scope.client || !scope.userId) {
      setProfileState({ scope, rows: [], status: 'error' });
      setStorageError(t('drawAuthNotReadyError'));
    } else {
      setProfileState({ scope, rows: [], status: 'loading' });
      void loadMapDrawPresets(scope.client, scope.userId, request.signal).then(rows => {
        if (request.signal.aborted || currentScope.current !== scope) return;
        setProfileState({ scope, rows, status: 'ready' });
      }).catch(error => {
        if (request.signal.aborted || currentScope.current !== scope) return;
        setProfileState({ scope, rows: [], status: 'error' });
        setStorageError(error instanceof Error ? error.message : t('drawCloudLoadError'));
      });
    }
    return () => request.abort();
  }, [scope, loadAttempt]);
  const [dimensions, setDimensions] = useState(() => ({ width: String(Number((value.width * 100).toFixed(1))), height: String(Number((value.height * 100).toFixed(1))) }));
  useEffect(() => {
    setDimensions({ width: String(Number((value.width * 100).toFixed(1))), height: String(Number((value.height * 100).toFixed(1))) });
  }, [value.width, value.height]);

  function changeDimension(key: 'width' | 'height', input: string) {
    setDimensions(current => ({ ...current, [key]: input }));
    const number = Number(input);
    if (input.trim() && Number.isFinite(number) && number >= .1 && number <= 100) onChange({ ...value, [key]: Math.round(number * 10) / 1000 });
  }
  const validDimensions = Object.values(dimensions).every(input => input.trim() && Number.isFinite(Number(input)) && Number(input) >= .1 && Number(input) <= 100);
  const valid = validDimensions && validDrawPreset(value);

  function saveLocalProfiles(next: SavedPreset[]): boolean {
    try {
      window.localStorage.setItem(profilesKey, JSON.stringify(next));
      setProfileState({ scope, rows: next, status: 'ready' }); setStorageError(''); return true;
    } catch { setStorageError(t('drawLocalSaveError')); return false; }
  }

  async function saveProfile() {
    if (!valid || !name.trim() || !ready || busy) return;
    const title = name.trim();
    const previous = profiles.find(profile => profile.name === title);
    if (!previous && profiles.length >= 20) { setStorageError(t('drawMaxPresetsError')); return; }
    const attempt = previous ?? (saveAttempt.current?.name === title ? saveAttempt.current : { id: operationId(), name: title });
    saveAttempt.current = { id: attempt.id, name: title };
    const profile: SavedPreset = { id: attempt.id, name: title, value: { ...value } };
    if (!scope.cloud) {
      if (saveLocalProfiles([profile, ...profiles.filter(row => row.id !== profile.id)])) { setName(''); setNaming(false); setNotice(t('drawSavedLocalNotice')); saveAttempt.current = null; }
      return;
    }
    if (!scope.client || !scope.userId) return;
    const request = new AbortController(); mutation.current = request;
    setBusy(true); setStorageError(''); setNotice('');
    try {
      const saved = await saveMapDrawPreset(scope.client, scope.userId, profile, request.signal);
      if (!mounted.current || request.signal.aborted || currentScope.current !== scope) return;
      setProfileState(current => ({ scope, status: 'ready', rows: [saved, ...current.rows.filter(row => row.id !== saved.id)] }));
      setName(''); setNaming(false); setNotice(t('drawSavedCloudNotice')); saveAttempt.current = null;
    } catch (error) {
      if (!mounted.current || request.signal.aborted || currentScope.current !== scope) return;
      setStorageError(error instanceof Error ? error.message : t('drawSaveCloudError'));
    } finally { if (mounted.current && currentScope.current === scope && !request.signal.aborted) setBusy(false); }
  }

  async function deleteProfile(profile: SavedPreset) {
    if (!ready || busy) return;
    if (!scope.cloud) { if (saveLocalProfiles(profiles.filter(row => row.id !== profile.id))) setNotice(t('drawDeletedLocalNotice')); return; }
    if (!scope.client || !scope.userId) return;
    const request = new AbortController(); mutation.current = request;
    setBusy(true); setStorageError(''); setNotice('');
    try {
      await deleteMapDrawPreset(scope.client, scope.userId, profile.id, request.signal);
      if (!mounted.current || request.signal.aborted || currentScope.current !== scope) return;
      setProfileState(current => ({ ...current, rows: current.rows.filter(row => row.id !== profile.id) }));
      setNotice(t('drawDeletedCloudNotice'));
    } catch (error) {
      if (!mounted.current || request.signal.aborted || currentScope.current !== scope) return;
      setStorageError(error instanceof Error ? error.message : t('drawDeleteCloudError'));
    } finally { if (mounted.current && currentScope.current === scope && !request.signal.aborted) setBusy(false); }
  }

  return <div className="map-draw-preset">
    <header><strong>{t('drawHeading')}</strong><kbd>D</kbd></header>
    <p>{t('drawIntro')}</p>
    <div ref={prefixField} className="map-draw-prefix" data-map-ws-escape-local={prefixOpen ? '' : undefined}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPrefixOpen(false); }}>
      <label htmlFor={`${listId}-input`}>{t('batchPrefixLabel')}</label>
      <div className="map-draw-prefix-control">
        <input id={`${listId}-input`} ref={prefixInput} role="combobox" aria-label={t('drawPrefixInputAria')} aria-autocomplete="none"
          aria-expanded={prefixOpen} aria-controls={`${listId}-options`} aria-activedescendant={prefixOpen && activePrefix >= 0 ? `${listId}-option-${activePrefix}` : undefined}
          autoComplete="off" value={value.prefix} maxLength={40} onClick={showPrefixes}
          onChange={event => { onChange({ ...value, prefix: event.currentTarget.value }); setActivePrefix(-1); }}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (!prefixOpen) {
                showPrefixes();
                if (event.key === 'ArrowUp') setActivePrefix(prefixOptions.length - 1);
                else if (!prefixOptions.includes(canonicalPrefix) && prefixOptions.length) setActivePrefix(0);
              }
              else if (prefixOptions.length) setActivePrefix(index => event.key === 'ArrowDown'
                ? (index + 1) % prefixOptions.length : index <= 0 ? prefixOptions.length - 1 : index - 1);
            } else if (event.key === 'Enter' && prefixOpen && activePrefix >= 0 && prefixOptions[activePrefix]) {
              event.preventDefault(); choosePrefix(prefixOptions[activePrefix]);
            } else if (event.key === 'Escape' && prefixOpen) {
              event.preventDefault(); event.stopPropagation(); setPrefixOpen(false);
            } else if (event.key === 'Tab') setPrefixOpen(false);
          }} />
        <button type="button" className="map-draw-prefix-toggle" aria-label={t('drawShowAllPrefixesAria')} aria-expanded={prefixOpen}
          aria-controls={`${listId}-options`} title={t('drawShowAllPrefixesTitle')}
          onPointerDown={event => event.preventDefault()} onClick={() => { if (prefixOpen) setPrefixOpen(false); else { showPrefixes(); prefixInput.current?.focus({ preventScroll: true }); } }}><ChevronDown size={14} /></button>
      </div>
      {prefixOpen && <div className="map-draw-prefix-popover">
        <div id={`${listId}-options`} className="map-draw-prefix-options" role="listbox" aria-label={t('drawExistingPrefixesAria')}>
          {prefixOptions.length ? prefixOptions.map((prefix, index) => <button key={prefix} id={`${listId}-option-${index}`} type="button" role="option"
            tabIndex={-1} aria-selected={canonicalPrefix === prefix} data-active={index === activePrefix || undefined}
            onPointerDown={event => event.preventDefault()} onPointerMove={() => setActivePrefix(index)} onClick={() => choosePrefix(prefix)}>
            <span>{prefix}</span>{canonicalPrefix === prefix && <Check size={13} />}
          </button>) : <p className="map-draw-prefix-empty">{t('drawNoPrefixesEmpty')}</p>}
        </div>
        <small>{t('drawPrefixHint')}</small>
      </div>}
    </div>
    <div className="map-draw-preset-shape"><span>{t('batchCellShapeLabel')}</span><SplitTypePicker splitNumbering={splitNumbering} label={t('drawShapePickerAria')} value={value.shape} onChange={shape => {
      if (shape) onChange({ ...value, shape });
    }} /></div>
    <div className="map-draw-preset-size">
      {(['width', 'height'] as const).map(key => <label key={key}>{key === 'width' ? t('drawWidthLabel') : t('drawHeightLabel')}<input type="number" min="0.1" max="100" step="0.1"
        aria-label={key === 'width' ? t('drawWidthAria') : t('drawHeightAria')} value={dimensions[key]} onChange={event => changeDimension(key, event.currentTarget.value)}
        onBlur={() => setDimensions(current => ({ ...current, [key]: String(Number((value[key] * 100).toFixed(1))) }))} /></label>)}
    </div>
    <small>{t('drawSizeHint')}</small>
    {onOpenMatrix && <button type="button" className="map-draw-preset-matrix" data-map-ws-close-popup onClick={onOpenMatrix}><Grid2X2 size={14} />{t('drawOpenMatrixButton')}</button>}
    {!valid && <p role="alert" className="map-draw-preset-error">{t('drawInvalidAlert')}</p>}
    <div className="map-draw-preset-profiles">
      <strong>{scope.cloud ? t('drawMyPresetsCloud') : t('drawMyPresetsLocal')}</strong>
      {!ready && profileState.status !== 'error' && <p role="status">{t('drawLoadingPresets')}</p>}
      {profiles.length ? <ul>{profiles.map(profile => <li key={profile.id}>
        <button type="button" className="map-draw-preset-use" onClick={() => onChange({ ...profile.value })} title={`${profile.value.prefix} · ${mapsCellShapeLabel(t, profile.value.shape, splitNumbering)}`}>
          <span>{profile.name}</span><small>{profile.value.prefix} · {Number((profile.value.width * 100).toFixed(1))}% × {Number((profile.value.height * 100).toFixed(1))}%</small>
        </button>
        <button type="button" className="map-draw-preset-delete" aria-label={t('drawDeletePresetAria', { name: profile.name })} title={t('drawDeletePresetTitle')} disabled={busy || !ready} onClick={() => void deleteProfile(profile)}><Trash2 size={14} /></button>
      </li>)}</ul> : ready ? <p>{t('drawNoPresetsEmpty')}</p> : null}
      {naming ? <form aria-label={t('drawNameFormAria')} data-map-ws-escape-local onSubmit={event => { event.preventDefault(); void saveProfile(); }}
        onKeyDown={event => { if (event.key === 'Escape' && !busy) { event.preventDefault(); event.stopPropagation(); setNaming(false); setName(''); saveAttempt.current = null; } }}>
        <input autoFocus aria-label={t('drawNameInputAria')} placeholder={t('drawNamePlaceholder')} value={name} maxLength={40} disabled={busy || !ready} onChange={event => setName(event.currentTarget.value)} />
        <button type="submit" disabled={!valid || !name.trim() || busy || !ready} aria-label={t('drawConfirmSaveAria')} title={t('drawConfirmSaveTitle')}><BookmarkPlus size={16} /></button>
        <button type="button" disabled={busy} aria-label={t('drawCancelSaveAria')} onClick={() => { setNaming(false); setName(''); saveAttempt.current = null; }}><X size={14} /></button>
      </form> : <button type="button" disabled={!valid || !ready || busy} aria-label={t('drawSavePresetAria')} onClick={() => { setNaming(true); setNotice(''); }}><BookmarkPlus size={14} /> {t('drawSavePresetButton')}</button>}
      {busy && <p role="status">{t('drawSyncingCloud')}</p>}
      {notice && <p role="status">{notice}</p>}
      {storageError && <div><p role="alert" className="map-draw-preset-error">{storageError}</p><button type="button" disabled={busy} onClick={() => setLoadAttempt(attempt => attempt + 1)}>{t('drawReloadPresets')}</button></div>}
    </div>
  </div>;
}
