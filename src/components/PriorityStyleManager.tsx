import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AlertTriangle,
  Check,
  Eye,
  Lock,
  Palette,
  Pencil,
  Plus,
  RotateCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  BUILT_IN_PRIORITY_DISPLAY_PRESETS,
  clonePriorityDisplayTiers,
  createDefaultCustomPriorityTiers,
  FIVE_TIER_PRIORITIES,
  MAX_TEAM_PRIORITY_DISPLAY_STYLES,
  normalizeResolvedPriorityDisplayStyle,
  PRIORITY_DISPLAY_PRESET_LABELS,
  PRIORITY_DISPLAY_STYLE_NAME_MAX_LENGTH,
  PRIORITY_DISPLAY_TIER_LABEL_MAX_LENGTH,
  PRIORITY_DISPLAY_TONE_LABELS,
  PRIORITY_DISPLAY_TONES,
  STANDARD_PRIORITY_DISPLAY_LABELS,
  THREE_TIER_PRIORITIES,
  validatePriorityDisplayStyleName,
  validatePriorityDisplayTierLabel,
  findDuplicatePriorityTierLabels,
  type BuiltInPriorityDisplayPreset,
  type DemandPriority,
  type EventPriorityMode,
  type PriorityDisplayTiers,
  type PriorityDisplayTone,
  type ResolvedPriorityDisplayStyle,
  type TeamPriorityDisplayStyle,
} from '../domain/priority.ts';
import type { AppearanceScene } from '../lib/appearance.ts';
import {
  deleteTeamPriorityDisplayStyle,
  listTeamPriorityDisplayStyles,
  PriorityDisplayStyleAccessError,
  PriorityDisplayStyleConflictError,
  PriorityDisplayStyleLimitError,
  PriorityDisplayStyleProvider,
  updateEventPriorityDisplayStyle,
  upsertTeamPriorityDisplayStyle,
  type UpdateEventPriorityDisplayStyleInput,
} from '../lib/priority-display-style.ts';
import { getLocale, type SupportedLocale } from '../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages, type WorkspaceMessageKey } from '../i18n/workspace.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
import { FieldPriorityPill } from './FieldPriorityPill.tsx';
import TaskPriorityPicker from './TaskPriorityPicker.tsx';
import './priority-style-manager.css';

/* --------------------------------------------------------------------------
 * Shared constants & helpers
 * -------------------------------------------------------------------------- */

type PreviewMode = 'five_tier' | 'three_tier';
type Notice = { tone: 'ok' | 'info'; text: string };
type SaveError = { kind: 'conflict' | 'limit' | 'access' | 'generic'; message: string };

const FIVE_TIERS: readonly DemandPriority[] = FIVE_TIER_PRIORITIES;
const THREE_TIERS: readonly DemandPriority[] = THREE_TIER_PRIORITIES;
const THREE_TIER_SET: ReadonlySet<DemandPriority> = new Set(THREE_TIERS);
/** Placeholder id so an unsaved draft still passes custom-style normalization in previews. */
const DRAFT_PREVIEW_STYLE_ID = '00000000-0000-4000-8000-000000000000';

const PRESET_DESC_KEYS: Readonly<Record<BuiltInPriorityDisplayPreset, WorkspaceMessageKey>> = {
  standard: 'prioBuiltInDescStandard',
  numeric_asc: 'prioBuiltInDescNumAsc',
  numeric_desc: 'prioBuiltInDescNumDesc',
  stars: 'prioBuiltInDescStars',
};

function codePointCount(value: string): number {
  return [...value.trim()].length;
}

function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function toResolvedStyle(style: TeamPriorityDisplayStyle): ResolvedPriorityDisplayStyle {
  return {
    preset: 'custom',
    styleId: style.id,
    styleName: style.name,
    tiers: clonePriorityDisplayTiers(style.tiers),
  };
}

function coercePreviewValue(mode: PreviewMode, value: DemandPriority): DemandPriority {
  if (mode === 'three_tier' && !THREE_TIER_SET.has(value)) return value === 'must' ? 'high' : 'low';
  return value;
}

type PillStripProps = {
  style: ResolvedPriorityDisplayStyle;
  mode: PreviewMode;
  /** Accessible group name; omit when the strip sits inside a button. */
  label?: string;
  dimmed?: boolean;
};

function PillStrip({ style, mode, label, dimmed = false }: PillStripProps) {
  const tiers = mode === 'five_tier' ? FIVE_TIERS : THREE_TIERS;
  return (
    <PriorityDisplayStyleProvider mode={mode} style={style}>
      <span
        className="priority-style-mgr__strip"
        role={label ? 'group' : undefined}
        aria-label={label}
        data-dimmed={dimmed || undefined}
      >
        {tiers.map(tier => (
          <FieldPriorityPill key={tier} priority={tier} showNormal />
        ))}
      </span>
    </PriorityDisplayStyleProvider>
  );
}

function Spinner() {
  return <span className="priority-style-mgr__spinner" aria-hidden="true" />;
}

/* --------------------------------------------------------------------------
 * Starter templates
 * -------------------------------------------------------------------------- */

type Starter = { id: string; title: string; name: string; tiers: PriorityDisplayTiers };

function tiersOf(spec: Record<DemandPriority, readonly [string, PriorityDisplayTone]>): PriorityDisplayTiers {
  return {
    must: { label: spec.must[0], tone: spec.must[1] },
    high: { label: spec.high[0], tone: spec.high[1] },
    normal: { label: spec.normal[0], tone: spec.normal[1] },
    low: { label: spec.low[0], tone: spec.low[1] },
    casual: { label: spec.casual[0], tone: spec.casual[1] },
  };
}

function buildStarters(locale: SupportedLocale): readonly Starter[] {
  const t = getWorkspaceTranslator(locale);
  const stdTitle = t('prioTplStandardTitle');
  const emojiTitle = t('prioTplEmojiTitle');
  return [
    { id: 'standard', title: stdTitle, name: stdTitle, tiers: createDefaultCustomPriorityTiers(locale) },
    {
      id: 'letter',
      title: 'S/A/B/C/D',
      name: t('prioTplLetterName'),
      tiers: tiersOf({
        must: ['S', 'danger'], high: ['A', 'warn'], normal: ['B', 'neutral'], low: ['C', 'info'], casual: ['D', 'muted'],
      }),
    },
    {
      id: 'p-level',
      title: 'P0–P4',
      name: t('prioTplP0P4Name'),
      tiers: tiersOf({
        must: ['P0', 'danger'], high: ['P1', 'terracotta'], normal: ['P2', 'neutral'], low: ['P3', 'sky'], casual: ['P4', 'muted'],
      }),
    },
    {
      id: 'emoji',
      title: emojiTitle,
      name: emojiTitle,
      tiers: tiersOf({
        must: [t('prioTplEmojiMust'), 'danger'],
        high: [t('prioTplEmojiHigh'), 'warn'],
        normal: [t('prioTplEmojiNormal'), 'accent'],
        low: [t('prioTplEmojiLow'), 'pine'],
        casual: [t('prioTplEmojiCasual'), 'muted'],
      }),
    },
  ];
}

const STARTER_NAMES: ReadonlySet<string> = new Set([
  ...buildStarters('zh-CN').map(starter => starter.name),
  ...buildStarters('ja').map(starter => starter.name),
]);

/* --------------------------------------------------------------------------
 * Studio (create / edit panel)
 * -------------------------------------------------------------------------- */

type StudioDraft = {
  styleId: string | null;
  revision: number | null;
  name: string;
  tiers: PriorityDisplayTiers;
  starterId: string | null;
};

function draftFromStyle(style: TeamPriorityDisplayStyle): StudioDraft {
  return {
    styleId: style.id,
    revision: style.revision,
    name: style.name,
    tiers: clonePriorityDisplayTiers(style.tiers),
    starterId: null,
  };
}

function draftToPreviewStyle(draft: StudioDraft, locale: SupportedLocale): ResolvedPriorityDisplayStyle {
  const nameCheck = validatePriorityDisplayStyleName(draft.name);
  const anchorLabels = STANDARD_PRIORITY_DISPLAY_LABELS[locale];
  const tiers = {} as PriorityDisplayTiers;
  for (const tier of FIVE_TIERS) {
    const check = validatePriorityDisplayTierLabel(draft.tiers[tier].label);
    tiers[tier] = { label: check.ok ? check.value : anchorLabels[tier], tone: draft.tiers[tier].tone };
  }
  return {
    preset: 'custom',
    styleId: draft.styleId ?? DRAFT_PREVIEW_STYLE_ID,
    styleName: nameCheck.ok ? nameCheck.value : getWorkspaceTranslator(locale)('prioPreviewFallbackName'),
    tiers,
  };
}

function nameFieldId(idBase: string): string {
  return `${idBase}-name`;
}

function labelFieldId(idBase: string, tier: DemandPriority): string {
  return `${idBase}-label-${tier}`;
}

type StudioProps = {
  idBase: string;
  draft: StudioDraft;
  attempted: boolean;
  saving: boolean;
  reloading: boolean;
  saveError: SaveError | null;
  scene?: AppearanceScene;
  onDraftChange: (updater: (current: StudioDraft) => StudioDraft) => void;
  onSave: () => void;
  onCancel: () => void;
  onReload: () => void;
};

function PriorityStyleStudio({
  idBase,
  draft,
  attempted,
  saving,
  reloading,
  saveError,
  scene,
  onDraftChange,
  onSave,
  onCancel,
  onReload,
}: StudioProps) {
  const { t, locale } = useWorkspaceMessages();
  const [previewMode, setPreviewMode] = useState<PreviewMode>('five_tier');
  const [previewValue, setPreviewValue] = useState<DemandPriority>('high');
  const nameInputRef = useRef<HTMLInputElement>(null);
  const previewStyle = useMemo(() => draftToPreviewStyle(draft, locale), [draft, locale]);
  const starters = useMemo(() => buildStarters(locale), [locale]);
  const anchorLabels = STANDARD_PRIORITY_DISPLAY_LABELS[locale];
  const toneLabels = PRIORITY_DISPLAY_TONE_LABELS[locale];
  const isEdit = draft.styleId !== null;
  const titleId = `${idBase}-studio-title`;
  const nameId = nameFieldId(idBase);
  const nameErrorId = `${nameId}-error`;
  const nameCheck = validatePriorityDisplayStyleName(draft.name);
  const nameLength = codePointCount(draft.name);
  const showNameError = !nameCheck.ok && (attempted || draft.name.trim() !== '');

  useEffect(() => {
    nameInputRef.current?.focus();
  }, []);

  function applyStarter(starter: Starter) {
    onDraftChange(current => {
      const trimmed = current.name.trim();
      return {
        ...current,
        starterId: starter.id,
        tiers: clonePriorityDisplayTiers(starter.tiers),
        name: !trimmed || STARTER_NAMES.has(trimmed) ? starter.name : current.name,
      };
    });
  }

  function setTierLabel(tier: DemandPriority, label: string) {
    onDraftChange(current => ({
      ...current,
      starterId: null,
      tiers: { ...current.tiers, [tier]: { ...current.tiers[tier], label } },
    }));
  }

  function setTierTone(tier: DemandPriority, tone: PriorityDisplayTone) {
    onDraftChange(current => ({
      ...current,
      starterId: null,
      tiers: { ...current.tiers, [tier]: { ...current.tiers[tier], tone } },
    }));
  }

  // Not a <form>: the studio may be mounted inside a host settings form.
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (saving || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      onSave();
    }
  }

  return (
    <div
      className="priority-style-mgr__studio"
      role="group"
      aria-labelledby={titleId}
      aria-busy={saving || undefined}
      onKeyDown={handleKeyDown}
    >
      <div className="priority-style-mgr__studio-head">
        <div className="priority-style-mgr__studio-heading">
          <h4 id={titleId} className="priority-style-mgr__studio-title">
            {isEdit ? t('prioEditStyleTitle') : t('prioCreateStyleTitle')}
          </h4>
          <p className="priority-style-mgr__studio-sub">
            {t('prioEditorHelp')}
          </p>
        </div>
        <Button
          size="icon"
          variant="ghost"
          scene={scene}
          className="priority-style-mgr__icon-btn"
          aria-label={isEdit ? t('prioCancelEditAria') : t('prioCancelCreateAria')}
          disabled={saving}
          onClick={onCancel}
        >
          <X size={16} aria-hidden="true" />
        </Button>
      </div>

      <fieldset className="priority-style-mgr__fieldset" disabled={saving}>
        {!isEdit && (
          <div className="priority-style-mgr__starters" role="group" aria-labelledby={`${idBase}-starters`}>
            <span id={`${idBase}-starters`} className="priority-style-mgr__starters-label">
              <Sparkles size={13} aria-hidden="true" />
              {t('prioQuickApply')}
            </span>
            <div className="priority-style-mgr__starter-list">
              {starters.map(starter => (
                <button
                  key={starter.id}
                  type="button"
                  className="priority-style-mgr__starter"
                  aria-pressed={draft.starterId === starter.id}
                  onClick={() => applyStarter(starter)}
                >
                  <span className="priority-style-mgr__starter-title">{starter.title}</span>
                  <span className="priority-style-mgr__dots" aria-hidden="true">
                    {FIVE_TIERS.map(tier => (
                      <span key={tier} className="priority-style-mgr__dot" data-swatch-tone={starter.tiers[tier].tone} />
                    ))}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="priority-style-mgr__field">
          <div className="priority-style-mgr__field-row">
            <label htmlFor={nameId} className="priority-style-mgr__field-label">{t('prioStyleNameLabel')}</label>
            <span
              className="priority-style-mgr__counter"
              data-over={nameLength > PRIORITY_DISPLAY_STYLE_NAME_MAX_LENGTH || undefined}
              aria-hidden="true"
            >
              {nameLength} / {PRIORITY_DISPLAY_STYLE_NAME_MAX_LENGTH}
            </span>
          </div>
          <input
            ref={nameInputRef}
            id={nameId}
            className="priority-style-mgr__input"
            type="text"
            autoComplete="off"
            enterKeyHint="done"
            placeholder={t('prioStyleNamePlaceholder')}
            value={draft.name}
            aria-invalid={showNameError || undefined}
            aria-describedby={showNameError ? nameErrorId : undefined}
            onChange={event => {
              const name = event.target.value;
              onDraftChange(current => ({ ...current, name }));
            }}
          />
          {showNameError && !nameCheck.ok && (
            <p id={nameErrorId} className="priority-style-mgr__field-error">{nameCheck.error}</p>
          )}
        </div>

        <div className="priority-style-mgr__matrix" role="group" aria-label={t('prioMatrixAria')}>
          <div className="priority-style-mgr__matrix-head" aria-hidden="true">
            <span>{t('prioColTier')}</span>
            <span>{t('prioColLabel')}</span>
            <span>{t('prioColTone')}</span>
          </div>
          {(() => {
            const duplicateTiers = new Set(findDuplicatePriorityTierLabels(draft.tiers));
            return FIVE_TIERS.map(tier => {
            const config = draft.tiers[tier];
            const anchor = anchorLabels[tier];
            const inThree = THREE_TIER_SET.has(tier);
            const inputId = labelFieldId(idBase, tier);
            const errorId = `${inputId}-error`;
            const check = validatePriorityDisplayTierLabel(config.label);
            const isDuplicate = check.ok && duplicateTiers.has(tier);
            const errorText = !check.ok
              ? check.error
              : isDuplicate
                ? t('prioDuplicateTierErr')
                : '';
            const length = codePointCount(config.label);
            const showError = Boolean(errorText) && (attempted || config.label.trim() !== '');
            return (
              <div key={tier} className="priority-style-mgr__tier-row" data-tier={tier}>
                <div className="priority-style-mgr__anchor">
                  <span className="priority-style-mgr__anchor-name">{anchor}</span>
                  <span className="priority-style-mgr__anchor-scope" data-scope={inThree ? 'three' : 'five'}>
                    {inThree ? t('prioThreeTierVisible') : t('prioFiveTierOnly')}
                  </span>
                </div>
                <div className="priority-style-mgr__tier-input">
                  <div className="priority-style-mgr__input-shell">
                    <input
                      id={inputId}
                      className="priority-style-mgr__input priority-style-mgr__input--tier"
                      type="text"
                      autoComplete="off"
                      enterKeyHint="done"
                      value={config.label}
                      placeholder={anchor}
                      aria-label={t('prioTierLabelInputAria', { anchor })}
                      aria-invalid={showError || undefined}
                      aria-describedby={showError ? errorId : undefined}
                      onChange={event => setTierLabel(tier, event.target.value)}
                    />
                    <span
                      className="priority-style-mgr__counter priority-style-mgr__counter--inset"
                      data-over={length > PRIORITY_DISPLAY_TIER_LABEL_MAX_LENGTH || undefined}
                      aria-hidden="true"
                    >
                      {length} / {PRIORITY_DISPLAY_TIER_LABEL_MAX_LENGTH}
                    </span>
                  </div>
                  {showError && errorText && (
                    <p id={errorId} className="priority-style-mgr__field-error">{errorText}</p>
                  )}
                </div>
                <div className="priority-style-mgr__swatches" role="group" aria-label={t('prioTierToneGroupAria', { anchor })}>
                  {PRIORITY_DISPLAY_TONES.map(tone => {
                    const pressed = config.tone === tone;
                    return (
                      <button
                        key={tone}
                        type="button"
                        className="priority-style-mgr__swatch"
                        data-swatch-tone={tone}
                        aria-pressed={pressed}
                        aria-label={toneLabels[tone]}
                        title={toneLabels[tone]}
                        onClick={() => setTierTone(tier, tone)}
                      >
                        {pressed && <Check size={12} strokeWidth={3} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          });
          })()}
        </div>
      </fieldset>

      <section className="priority-style-mgr__preview" aria-labelledby={`${idBase}-preview-title`}>
        <h5 id={`${idBase}-preview-title`} className="priority-style-mgr__preview-title">
          <Eye size={14} aria-hidden="true" />
          {t('prioLivePreview')}
        </h5>
        <div className="priority-style-mgr__preview-row">
          <span className="priority-style-mgr__preview-tag">{t('actPriorityFiveTier')}</span>
          <PillStrip style={previewStyle} mode="five_tier" label={t('prioFivePreviewAria')} />
        </div>
        <div className="priority-style-mgr__preview-row">
          <span className="priority-style-mgr__preview-tag">{t('actPriorityThreeTier')}</span>
          <PillStrip style={previewStyle} mode="three_tier" label={t('prioThreePreviewAria')} />
        </div>
        <div className="priority-style-mgr__preview-picker">
          <div className="priority-style-mgr__preview-picker-head">
            <span className="priority-style-mgr__preview-caption">{t('prioPickerCaption')}</span>
            <SegmentedControl<PreviewMode>
              size="sm"
              scene={scene}
              value={previewMode}
              onValueChange={setPreviewMode}
              aria-label={t('prioPreviewModeAria')}
            >
              <SegmentedControlItem value="five_tier">{t('prioFivePreviewTab')}</SegmentedControlItem>
              <SegmentedControlItem value="three_tier">{t('prioThreePreviewTab')}</SegmentedControlItem>
            </SegmentedControl>
          </div>
          <PriorityDisplayStyleProvider mode={previewMode} style={previewStyle}>
            <TaskPriorityPicker
              mode={previewMode}
              value={coercePreviewValue(previewMode, previewValue)}
              label={t('actFieldPriority')}
              onChange={setPreviewValue}
            />
          </PriorityDisplayStyleProvider>
        </div>
      </section>

      {saveError && (
        <div className="priority-style-mgr__banner" data-tone={saveError.kind === 'conflict' ? 'warn' : 'danger'} role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <p className="priority-style-mgr__banner-text">{saveError.message}</p>
          {saveError.kind === 'conflict' && (
            <Button size="sm" variant="secondary" scene={scene} loading={reloading} onClick={onReload}>
              {!reloading && <RotateCw size={13} aria-hidden="true" />}
              {t('prioReloadBtn')}
            </Button>
          )}
        </div>
      )}

      <div className="priority-style-mgr__studio-foot">
        <Button variant="ghost" scene={scene} disabled={saving} onClick={onCancel}>{t('commonCancel')}</Button>
        <Button variant="primary" scene={scene} loading={saving} onClick={onSave}>
          {!saving && <Check size={14} aria-hidden="true" />}
          {isEdit ? t('prioSaveChangesBtn') : t('prioSaveStyleBtn')}
        </Button>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------
 * TeamPriorityStyleManager
 * -------------------------------------------------------------------------- */

export type TeamPriorityStyleManagerProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  canManage: boolean;
  disabled?: boolean;
  scene?: AppearanceScene;
  onStylesChanged?: (styles: TeamPriorityDisplayStyle[]) => void;
};

type LoadStatus = 'loading' | 'ready' | 'error';

export function TeamPriorityStyleManager({
  client,
  userId,
  teamId,
  canManage,
  disabled = false,
  scene,
  onStylesChanged,
}: TeamPriorityStyleManagerProps): ReactElement {
  const { t, locale } = useWorkspaceMessages();
  const idBase = useId();
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [styles, setStyles] = useState<TeamPriorityDisplayStyle[]>([]);
  const [serverCanManage, setServerCanManage] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [draft, setDraft] = useState<StudioDraft | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<SaveError | null>(null);
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<{ id: string; message: string } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const onStylesChangedRef = useRef(onStylesChanged);
  const mutationRef = useRef<AbortController | null>(null);
  const conflictReloadRef = useRef<{ styleId: string | null } | null>(null);

  useEffect(() => {
    onStylesChangedRef.current = onStylesChanged;
  }, [onStylesChanged]);

  // Reset all transient state whenever the scope changes; abort in-flight mutations on exit.
  useEffect(() => {
    setStatus('loading');
    setStyles([]);
    setServerCanManage(false);
    setUnsupported(false);
    setDraft(null);
    setAttempted(false);
    setSaving(false);
    setSaveError(null);
    setArmedDeleteId(null);
    setDeletingId(null);
    setDeleteError(null);
    setNotice(null);
    conflictReloadRef.current = null;
    return () => {
      mutationRef.current?.abort();
      mutationRef.current = null;
    };
  }, [client, userId, teamId]);

  useEffect(() => {
    const controller = new AbortController();
    setStatus(previous => (previous === 'ready' ? 'ready' : 'loading'));
    setRefreshing(true);
    setLoadError('');
    listTeamPriorityDisplayStyles(client, { teamId, userId }, controller.signal)
      .then(snapshot => {
        if (controller.signal.aborted) return;
        setStyles(snapshot.styles);
        setServerCanManage(snapshot.canManage);
        setUnsupported(snapshot.unsupported === true);
        setStatus('ready');
        setRefreshing(false);
        const pending = conflictReloadRef.current;
        conflictReloadRef.current = null;
        if (!pending) return;
        const msg = getWorkspaceTranslator(getLocale());
        const pendingId = pending.styleId;
        if (!pendingId) {
          setNotice({ tone: 'info', text: msg('prioReloadedListNotice') });
          return;
        }
        const latest = snapshot.styles.find(style => sameId(style.id, pendingId));
        if (latest) {
          setDraft(draftFromStyle(latest));
          setAttempted(false);
          setNotice({ tone: 'info', text: msg('prioReloadedLatestNotice', { name: latest.name }) });
        } else {
          setDraft(null);
          setNotice({ tone: 'info', text: msg('prioDeletedByOtherNotice') });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        conflictReloadRef.current = null;
        setLoadError(errorMessage(error, getWorkspaceTranslator(getLocale())('prioLoadErr')));
        setStatus('error');
        setRefreshing(false);
      });
    return () => controller.abort();
  }, [client, userId, teamId, reloadKey]);

  const effectiveCanManage = canManage && serverCanManage && !disabled && !unsupported;
  const roleAllowsManage = canManage && serverCanManage;
  const busy = saving || deletingId !== null;
  const atLimit = styles.length >= MAX_TEAM_PRIORITY_DISPLAY_STYLES;
  const editingId = draft?.styleId ?? null;
  const editingMissing = editingId !== null && !styles.some(style => sameId(style.id, editingId));
  const studioAtTop = draft !== null && (draft.styleId === null || editingMissing);

  function beginMutation(): AbortController {
    mutationRef.current?.abort();
    const controller = new AbortController();
    mutationRef.current = controller;
    return controller;
  }

  function endMutation(controller: AbortController) {
    if (mutationRef.current === controller) mutationRef.current = null;
  }

  function reload() {
    setReloadKey(key => key + 1);
  }

  function openCreate() {
    if (!effectiveCanManage || atLimit || busy) return;
    setDraft({
      styleId: null,
      revision: null,
      name: '',
      tiers: createDefaultCustomPriorityTiers(locale),
      starterId: 'standard',
    });
    setAttempted(false);
    setSaveError(null);
    setArmedDeleteId(null);
    setDeleteError(null);
    setNotice(null);
  }

  function openEdit(style: TeamPriorityDisplayStyle) {
    if (!effectiveCanManage || busy) return;
    setDraft(draftFromStyle(style));
    setAttempted(false);
    setSaveError(null);
    setArmedDeleteId(null);
    setDeleteError(null);
    setNotice(null);
  }

  function closeStudio() {
    if (saving) return;
    setDraft(null);
    setAttempted(false);
    setSaveError(null);
  }

  function handleDraftChange(updater: (current: StudioDraft) => StudioDraft) {
    setDraft(current => (current ? updater(current) : current));
  }

  function handleConflictReload() {
    conflictReloadRef.current = { styleId: draft?.styleId ?? null };
    setSaveError(null);
    reload();
  }

  async function handleSave() {
    if (!draft || saving || !effectiveCanManage) return;
    const nameCheck = validatePriorityDisplayStyleName(draft.name);
    const tiers = {} as PriorityDisplayTiers;
    let firstInvalidTier: DemandPriority | null = null;
    for (const tier of FIVE_TIERS) {
      const check = validatePriorityDisplayTierLabel(draft.tiers[tier].label);
      if (!check.ok) {
        firstInvalidTier ??= tier;
        continue;
      }
      tiers[tier] = { label: check.value, tone: draft.tiers[tier].tone };
    }
    const duplicateTiers = firstInvalidTier ? [] : findDuplicatePriorityTierLabels(tiers);
    if (!nameCheck.ok || firstInvalidTier || duplicateTiers.length > 0) {
      setAttempted(true);
      setSaveError(null);
      const focusId = !nameCheck.ok
        ? nameFieldId(idBase)
        : labelFieldId(idBase, firstInvalidTier ?? duplicateTiers[0] ?? 'must');
      document.getElementById(focusId)?.focus();
      return;
    }

    const controller = beginMutation();
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    try {
      const saved = await upsertTeamPriorityDisplayStyle(
        client,
        { teamId, userId },
        {
          styleId: draft.styleId,
          name: nameCheck.value,
          tiers,
          expectedRevision: draft.styleId ? draft.revision : undefined,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const existed = styles.some(style => sameId(style.id, saved.id));
      const next = existed
        ? styles.map(style => (sameId(style.id, saved.id) ? saved : style))
        : [...styles, saved];
      setStyles(next);
      setDraft(null);
      setAttempted(false);
      const msg = getWorkspaceTranslator(getLocale());
      setNotice({
        tone: 'ok',
        text: existed
          ? msg('prioSavedUpdatedNotice', { name: saved.name })
          : msg('prioSavedCreatedNotice', { name: saved.name }),
      });
      onStylesChangedRef.current?.(next);
    } catch (error) {
      if (controller.signal.aborted) return;
      const msg = getWorkspaceTranslator(getLocale());
      if (error instanceof PriorityDisplayStyleConflictError) {
        setSaveError({ kind: 'conflict', message: msg('prioConflictErr') });
      } else if (error instanceof PriorityDisplayStyleLimitError) {
        setSaveError({ kind: 'limit', message: error.message });
      } else if (error instanceof PriorityDisplayStyleAccessError) {
        setSaveError({ kind: 'access', message: error.message });
      } else {
        setSaveError({ kind: 'generic', message: errorMessage(error, msg('prioSaveErr')) });
      }
    } finally {
      endMutation(controller);
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  function armDelete(styleId: string) {
    if (!effectiveCanManage || busy) return;
    setArmedDeleteId(styleId);
    setDeleteError(null);
    setNotice(null);
  }

  function cancelDelete() {
    if (deletingId) return;
    setArmedDeleteId(null);
    setDeleteError(null);
  }

  async function confirmDelete(style: TeamPriorityDisplayStyle) {
    if (!effectiveCanManage || busy) return;
    const controller = beginMutation();
    setDeletingId(style.id);
    setDeleteError(null);
    try {
      const result = await deleteTeamPriorityDisplayStyle(client, { teamId, userId }, style.id, controller.signal);
      if (controller.signal.aborted) return;
      const next = styles.filter(item => !sameId(item.id, result.deletedId));
      setStyles(next);
      setArmedDeleteId(null);
      const msg = getWorkspaceTranslator(getLocale());
      setNotice({
        tone: 'ok',
        text: result.resetEventCount > 0
          ? msg('prioDeletedWithResetNotice', { name: style.name, count: result.resetEventCount })
          : msg('prioDeletedNotice', { name: style.name }),
      });
      onStylesChangedRef.current?.(next);
    } catch (error) {
      if (controller.signal.aborted) return;
      setDeleteError({ id: style.id, message: errorMessage(error, getWorkspaceTranslator(getLocale())('prioDeleteErr')) });
    } finally {
      endMutation(controller);
      if (!controller.signal.aborted) setDeletingId(null);
    }
  }

  const studio = draft ? (
    <PriorityStyleStudio
      key={draft.styleId ?? 'new'}
      idBase={idBase}
      draft={draft}
      attempted={attempted}
      saving={saving}
      reloading={refreshing}
      saveError={saveError}
      scene={scene}
      onDraftChange={handleDraftChange}
      onSave={() => void handleSave()}
      onCancel={closeStudio}
      onReload={handleConflictReload}
    />
  ) : null;

  function renderCard(style: TeamPriorityDisplayStyle) {
    const armed = armedDeleteId !== null && sameId(armedDeleteId, style.id);
    const deleting = deletingId !== null && sameId(deletingId, style.id);
    const nameId = `${idBase}-card-${style.id}`;
    const actionsLocked = busy || draft !== null;
    return (
      <article className="priority-style-mgr__card" data-armed={armed || undefined} aria-labelledby={nameId}>
        <div className="priority-style-mgr__card-head">
          <h4 id={nameId} className="priority-style-mgr__card-name">{style.name}</h4>
          {effectiveCanManage && !armed && (
            <div className="priority-style-mgr__card-actions">
              <Button
                size="sm"
                variant="ghost"
                scene={scene}
                disabled={actionsLocked}
                aria-label={t('prioEditNamedAria', { name: style.name })}
                onClick={() => openEdit(style)}
              >
                <Pencil size={14} aria-hidden="true" />
                <span className="priority-style-mgr__btn-text">{t('commonEdit')}</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                scene={scene}
                className="priority-style-mgr__danger-ghost"
                disabled={actionsLocked}
                aria-label={t('prioDeleteNamedAria', { name: style.name })}
                onClick={() => armDelete(style.id)}
              >
                <Trash2 size={14} aria-hidden="true" />
              </Button>
            </div>
          )}
        </div>
        <PillStrip style={toResolvedStyle(style)} mode="five_tier" label={t('prioNamedFivePreviewAria', { name: style.name })} />
        {armed && (
          <div
            className="priority-style-mgr__confirm"
            role="group"
            aria-label={t('prioConfirmDeleteNamedAria', { name: style.name })}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault();
                cancelDelete();
              }
            }}
          >
            <p className="priority-style-mgr__confirm-text">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{t('prioDeleteResetWarn')}</span>
            </p>
            {deleteError && sameId(deleteError.id, style.id) && (
              <p className="priority-style-mgr__inline-error" role="alert">{deleteError.message}</p>
            )}
            <div className="priority-style-mgr__confirm-actions">
              <Button size="sm" variant="ghost" scene={scene} disabled={deleting} autoFocus onClick={cancelDelete}>
                {t('commonCancel')}
              </Button>
              <Button size="sm" variant="danger" scene={scene} loading={deleting} onClick={() => void confirmDelete(style)}>
                {!deleting && <Trash2 size={13} aria-hidden="true" />}
                {t('commonConfirmDelete')}
              </Button>
            </div>
          </div>
        )}
      </article>
    );
  }

  const titleId = `${idBase}-title`;
  const showLibrary = status === 'ready' && !unsupported;

  return (
    <section
      className="priority-style-mgr"
      data-ui-scene={scene}
      aria-labelledby={titleId}
      aria-busy={status === 'loading' || undefined}
    >
      <header className="priority-style-mgr__head">
        <div className="priority-style-mgr__title-wrap">
          <span className="priority-style-mgr__icon" aria-hidden="true">
            <Palette size={16} />
          </span>
          <div className="priority-style-mgr__heading">
            <h3 id={titleId} className="priority-style-mgr__title">{t('prioLibraryTitle')}</h3>
            <p className="priority-style-mgr__subtitle">{t('prioLibrarySubtitle')}</p>
          </div>
        </div>
        {showLibrary && (
          <div className="priority-style-mgr__head-actions">
            <span
              className="priority-style-mgr__count"
              data-full={atLimit || undefined}
              aria-label={t('prioLibraryCountAria', { count: styles.length, max: MAX_TEAM_PRIORITY_DISPLAY_STYLES })}
            >
              {styles.length} / {MAX_TEAM_PRIORITY_DISPLAY_STYLES}
            </span>
            <Button
              size="icon"
              variant="ghost"
              scene={scene}
              className="priority-style-mgr__icon-btn"
              aria-label={t('prioRefreshListAria')}
              disabled={refreshing || busy}
              onClick={reload}
            >
              <RotateCw size={14} aria-hidden="true" data-spinning={refreshing || undefined} />
            </Button>
            {effectiveCanManage && styles.length > 0 && (
              <Button
                size="sm"
                variant="tonal"
                scene={scene}
                disabled={atLimit || busy || draft !== null}
                onClick={openCreate}
              >
                <Plus size={14} aria-hidden="true" />
                {t('prioCreateStyleTitle')}
              </Button>
            )}
          </div>
        )}
      </header>

      <div className="priority-style-mgr__live" role="status" aria-live="polite">
        {notice && (
          <div className="priority-style-mgr__notice" data-tone={notice.tone}>
            {notice.tone === 'ok' ? <Check size={14} aria-hidden="true" /> : <RotateCw size={14} aria-hidden="true" />}
            <span className="priority-style-mgr__notice-text">{notice.text}</span>
            <button
              type="button"
              className="priority-style-mgr__notice-close"
              aria-label={t('prioDismissNoticeAria')}
              onClick={() => setNotice(null)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {status === 'loading' && (
        <div className="priority-style-mgr__skeleton" role="status" aria-label={t('prioLoadingTeamStylesAria')}>
          <span className="priority-style-mgr__skeleton-row" />
          <span className="priority-style-mgr__skeleton-row" />
        </div>
      )}

      {status === 'error' && (
        <div className="priority-style-mgr__banner" data-tone="danger" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <p className="priority-style-mgr__banner-text">{loadError}</p>
          <Button size="sm" variant="secondary" scene={scene} loading={refreshing} onClick={reload}>
            {!refreshing && <RotateCw size={13} aria-hidden="true" />}
            {t('commonRetry')}
          </Button>
        </div>
      )}

      {status === 'ready' && unsupported && (
        <div className="priority-style-mgr__banner" data-tone="info" role="note">
          <Palette size={15} aria-hidden="true" />
          <p className="priority-style-mgr__banner-text">
            {t('prioUnsupportedSchema')}
          </p>
        </div>
      )}

      {showLibrary && !effectiveCanManage && (
        <p className="priority-style-mgr__hint">
          <Lock size={13} aria-hidden="true" />
          <span>
            {roleAllowsManage
              ? t('prioReadonlyDisabledNote')
              : t('prioReadonlyRoleNote')}
          </span>
        </p>
      )}

      {showLibrary && effectiveCanManage && atLimit && draft === null && (
        <p className="priority-style-mgr__hint" data-tone="warn">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{t('prioLimitReachedNote', { max: MAX_TEAM_PRIORITY_DISPLAY_STYLES })}</span>
        </p>
      )}

      {showLibrary && styles.length === 0 && draft === null && (
        <div className="priority-style-mgr__empty">
          <span className="priority-style-mgr__empty-icon" aria-hidden="true">
            <Sparkles size={20} />
          </span>
          <p className="priority-style-mgr__empty-title">{t('prioEmptyTitle')}</p>
          <p className="priority-style-mgr__empty-text">
            {effectiveCanManage
              ? t('prioEmptyEditableDesc')
              : t('prioEmptyReadonlyDesc')}
          </p>
          {effectiveCanManage && (
            <Button variant="primary" scene={scene} onClick={openCreate}>
              <Plus size={14} aria-hidden="true" />
              {t('prioCreateFirstBtn')}
            </Button>
          )}
        </div>
      )}

      {showLibrary && (styles.length > 0 || draft !== null) && (
        <ul className="priority-style-mgr__list" aria-label={t('prioTeamStylesListAria')}>
          {studioAtTop && <li className="priority-style-mgr__list-item">{studio}</li>}
          {styles.map(style => (
            <li key={style.id} className="priority-style-mgr__list-item">
              {editingId !== null && !editingMissing && sameId(editingId, style.id) ? studio : renderCard(style)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* --------------------------------------------------------------------------
 * EventPriorityStyleSelector
 * -------------------------------------------------------------------------- */

export type EventPriorityStyleSelectorProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  priorityMode: EventPriorityMode;
  value?: ResolvedPriorityDisplayStyle | null;
  disabled?: boolean;
  scene?: AppearanceScene;
  onUpdated?: (next: ResolvedPriorityDisplayStyle) => void;
};

type SelectorLoadStatus = 'loading' | 'ready' | 'error' | 'unsupported';

type CustomOption = { key: string; name: string; style: ResolvedPriorityDisplayStyle; styleId: string };

function optionKeyOf(style: ResolvedPriorityDisplayStyle): string {
  return style.preset === 'custom' && style.styleId ? `custom:${style.styleId.toLowerCase()}` : style.preset;
}

function resolvedStyleKey(style: ResolvedPriorityDisplayStyle): string {
  const tiers = style.tiers;
  if (style.preset !== 'custom' || !tiers) return style.preset;
  const tierKey = FIVE_TIERS.map(tier => `${tiers[tier].label}|${tiers[tier].tone}`).join(',');
  return `${optionKeyOf(style)}:${style.styleName ?? ''}:${tierKey}`;
}

export function EventPriorityStyleSelector({
  client,
  userId,
  teamId,
  eventId,
  priorityMode,
  value,
  disabled = false,
  scene,
  onUpdated,
}: EventPriorityStyleSelectorProps): ReactElement {
  const { t, locale } = useWorkspaceMessages();
  const presetLabels = PRIORITY_DISPLAY_PRESET_LABELS[locale];
  const idBase = useId();
  const normalizedValue = useMemo(() => normalizeResolvedPriorityDisplayStyle(value), [value]);
  const valueKey = resolvedStyleKey(normalizedValue);
  const [selected, setSelected] = useState<ResolvedPriorityDisplayStyle>(normalizedValue);
  const [syncedKey, setSyncedKey] = useState(valueKey);
  if (syncedKey !== valueKey) {
    setSyncedKey(valueKey);
    setSelected(normalizedValue);
  }

  const [styles, setStyles] = useState<TeamPriorityDisplayStyle[]>([]);
  const [loadStatus, setLoadStatus] = useState<SelectorLoadStatus>('loading');
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewValue, setPreviewValue] = useState<DemandPriority>('high');

  const onUpdatedRef = useRef(onUpdated);
  const mutationRef = useRef<AbortController | null>(null);
  const loadedScopeRef = useRef<string | null>(null);

  useEffect(() => {
    onUpdatedRef.current = onUpdated;
  }, [onUpdated]);

  useEffect(() => {
    setPendingKey(null);
    setError(null);
    setNotice(null);
    return () => {
      mutationRef.current?.abort();
      mutationRef.current = null;
    };
  }, [client, userId, teamId, eventId]);

  useEffect(() => {
    const controller = new AbortController();
    const scopeKey = `${teamId}:${userId}`;
    if (loadedScopeRef.current !== scopeKey) {
      loadedScopeRef.current = scopeKey;
      setStyles([]);
    }
    setLoadStatus('loading');
    setLoadError('');
    listTeamPriorityDisplayStyles(client, { teamId, userId }, controller.signal)
      .then(snapshot => {
        if (controller.signal.aborted) return;
        setStyles(snapshot.styles);
        setLoadStatus(snapshot.unsupported ? 'unsupported' : 'ready');
      })
      .catch((loadFailure: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(errorMessage(loadFailure, getWorkspaceTranslator(getLocale())('prioLoadErr')));
        setLoadStatus('error');
      });
    return () => controller.abort();
  }, [client, userId, teamId, reloadKey]);

  const activeKey = optionKeyOf(selected);
  const isOff = priorityMode === 'off';
  const stripMode: PreviewMode = priorityMode === 'five_tier' ? 'five_tier' : 'three_tier';
  const locked = disabled || pendingKey !== null || isOff;

  const customOptions = useMemo<CustomOption[]>(() => {
    const list: CustomOption[] = styles.map(style => ({
      key: `custom:${style.id.toLowerCase()}`,
      name: style.name,
      style: toResolvedStyle(style),
      styleId: style.id,
    }));
    if (selected.preset === 'custom' && selected.styleId && !list.some(option => option.key === activeKey)) {
      list.unshift({
        key: activeKey,
        name: selected.styleName ?? presetLabels.custom,
        style: selected,
        styleId: selected.styleId,
      });
    }
    return list;
  }, [styles, selected, activeKey, presetLabels]);

  async function choose(key: string, input: UpdateEventPriorityDisplayStyleInput) {
    if (key === activeKey || locked) return;
    mutationRef.current?.abort();
    const controller = new AbortController();
    mutationRef.current = controller;
    setPendingKey(key);
    setError(null);
    setNotice(null);
    try {
      const result = await updateEventPriorityDisplayStyle(
        client,
        { teamId, eventId, userId },
        input,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const next = normalizeResolvedPriorityDisplayStyle(result.priorityDisplayStyle);
      setSelected(next);
      onUpdatedRef.current?.(result.priorityDisplayStyle);
      const activeLocale = getLocale();
      const msg = getWorkspaceTranslator(activeLocale);
      if (input.preset === 'custom' && next.preset !== 'custom') {
        setNotice(msg('prioFallbackToStandardNotice'));
      } else {
        const name = next.preset === 'custom' && next.styleName
          ? next.styleName
          : PRIORITY_DISPLAY_PRESET_LABELS[activeLocale][next.preset];
        setNotice(msg('prioSwitchedStyleNotice', { name }));
      }
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(errorMessage(failure, getWorkspaceTranslator(getLocale())('prioEventStyleSaveErr')));
    } finally {
      if (mutationRef.current === controller) mutationRef.current = null;
      if (!controller.signal.aborted) setPendingKey(null);
    }
  }

  function renderOption(
    key: string,
    title: string,
    description: string | null,
    style: ResolvedPriorityDisplayStyle,
    input: UpdateEventPriorityDisplayStyleInput,
  ) {
    const active = key === activeKey;
    const pending = key === pendingKey;
    return (
      <button
        key={key}
        type="button"
        className="priority-style-sel__option"
        data-active={active || undefined}
        data-pending={pending || undefined}
        aria-pressed={active}
        aria-busy={pending || undefined}
        disabled={locked}
        onClick={() => void choose(key, input)}
      >
        <span className="priority-style-sel__option-head">
          <span className="priority-style-sel__option-title">{title}</span>
          <span className="priority-style-sel__option-mark" aria-hidden="true">
            {pending ? <Spinner /> : active ? <Check size={13} strokeWidth={3} /> : null}
          </span>
        </span>
        {description && <span className="priority-style-sel__option-desc">{description}</span>}
        <PillStrip style={style} mode={stripMode} dimmed={isOff} />
      </button>
    );
  }

  const titleId = `${idBase}-title`;
  const builtInId = `${idBase}-builtin`;
  const customId = `${idBase}-custom`;
  const showCustomSection = loadStatus !== 'unsupported' || customOptions.length > 0;

  return (
    <section
      className="priority-style-mgr priority-style-sel"
      data-ui-scene={scene}
      data-mode={priorityMode}
      aria-labelledby={titleId}
    >
      <header className="priority-style-mgr__head">
        <div className="priority-style-mgr__title-wrap">
          <span className="priority-style-mgr__icon" aria-hidden="true">
            <Palette size={16} />
          </span>
          <div className="priority-style-mgr__heading">
            <h3 id={titleId} className="priority-style-mgr__title">{t('prioSelectorTitle')}</h3>
            <p className="priority-style-mgr__subtitle">{t('prioSelectorSubtitle')}</p>
          </div>
        </div>
      </header>

      {isOff && (
        <p className="priority-style-mgr__hint" data-tone="info" role="note">
          <Eye size={13} aria-hidden="true" />
          <span>{t('prioSelectorOffNote')}</span>
        </p>
      )}

      <div className="priority-style-sel__section" role="group" aria-labelledby={builtInId}>
        <h4 id={builtInId} className="priority-style-sel__section-title">{t('prioBuiltInHeading')}</h4>
        <div className="priority-style-sel__grid">
          {BUILT_IN_PRIORITY_DISPLAY_PRESETS.map(preset => renderOption(
            preset,
            presetLabels[preset],
            t(PRESET_DESC_KEYS[preset]),
            { preset, styleId: null, styleName: null, tiers: null },
            { preset, styleId: null },
          ))}
        </div>
      </div>

      {showCustomSection && (
        <div className="priority-style-sel__section" role="group" aria-labelledby={customId}>
          <h4 id={customId} className="priority-style-sel__section-title">
            {t('prioTeamCustomHeading')}
            {loadStatus === 'loading' && <Spinner />}
          </h4>
          {loadStatus === 'error' && (
            <div className="priority-style-mgr__banner" data-tone="warn" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              <p className="priority-style-mgr__banner-text">{t('prioLoadErrWithBuiltIn', { error: loadError })}</p>
              <Button size="sm" variant="secondary" scene={scene} onClick={() => setReloadKey(key => key + 1)}>
                <RotateCw size={13} aria-hidden="true" />
                {t('commonRetry')}
              </Button>
            </div>
          )}
          {loadStatus === 'ready' && customOptions.length === 0 && (
            <p className="priority-style-sel__empty">{t('prioNoTeamCustomStyles')}</p>
          )}
          {customOptions.length > 0 && (
            <div className="priority-style-sel__grid">
              {customOptions.map(option => renderOption(
                option.key,
                option.name,
                null,
                option.style,
                { preset: 'custom', styleId: option.styleId },
              ))}
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="priority-style-mgr__banner" data-tone="danger" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <p className="priority-style-mgr__banner-text">{error}</p>
        </div>
      )}

      <div className="priority-style-mgr__live" role="status" aria-live="polite">
        {notice && (
          <div className="priority-style-mgr__notice" data-tone="ok">
            <Check size={14} aria-hidden="true" />
            <span className="priority-style-mgr__notice-text">{notice}</span>
            <button
              type="button"
              className="priority-style-mgr__notice-close"
              aria-label={t('prioDismissNoticeAria')}
              onClick={() => setNotice(null)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {priorityMode !== 'off' && (
        <div className="priority-style-sel__preview">
          <span className="priority-style-mgr__preview-title">
            <Eye size={14} aria-hidden="true" />
            {t('prioLivePreviewMode', { mode: priorityMode === 'five_tier' ? t('actPriorityFiveTier') : t('actPriorityThreeTier') })}
          </span>
          <PriorityDisplayStyleProvider mode={priorityMode} style={selected}>
            <TaskPriorityPicker
              mode={priorityMode}
              value={coercePreviewValue(priorityMode, previewValue)}
              label={t('prioPickerCaption')}
              onChange={setPreviewValue}
            />
          </PriorityDisplayStyleProvider>
        </div>
      )}
    </section>
  );
}
