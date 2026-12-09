import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Gauge,
  Info,
  KeyRound,
  Pencil,
  Power,
  RefreshCw,
  RotateCcw,
  Route,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import {
  PLATFORM_AI_CHANNEL_ORDER_PRESETS,
  PLATFORM_AI_MODELS,
  PLATFORM_AI_MODEL_META,
  PlatformSuperAdminError,
  channelOrderKey,
  fetchPlatformAiChannelStatus,
  isPlatformSuperAdminConflictError,
  listPlatformTeamAiQuotas,
  loadPlatformAiSettings,
  savePlatformAiSettings,
  savePlatformTeamAiQuota,
  validatePlatformModelOverrideInput,
  type PlatformAiChannelOrderPreset,
  type PlatformAiModelId,
  type PlatformAiModelOverride,
  type PlatformAiSettings,
  type PlatformAiUpstreamChannel,
  type PlatformChannelReadiness,
  type PlatformChannelStatusResult,
  type PlatformSlotReadiness,
  type PlatformTeamAiQuotaItem,
  type PlatformTeamAiQuotaPage,
} from '../lib/platform-super-admin.ts';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type ButtonSize,
  type ButtonVariant,
} from '../ui/index.ts';
import './platform-super-admin.css';

/* ==========================================================================
   Types & constants
   ========================================================================== */

export type PlatformSuperAdminPanelProps = {
  client: SupabaseClient;
  userId: string;
  onBusyChange?: (busy: boolean) => void;
};

type ModelId = PlatformAiModelId;
type Channel = PlatformAiUpstreamChannel;
type PresetKey = PlatformAiChannelOrderPreset['key'];
type WorkbenchTab = 'routing' | 'quota';
type LoadState = 'idle' | 'loading' | 'refreshing' | 'ready' | 'error';
type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'accent';
type OverrideField = 'direct' | 'tokenRouter';
type FieldErrors = Record<string, string>;

type OverrideDraft = { direct: string; tokenRouter: string };

type RoutingDraft = {
  modelOrder: ModelId[];
  enabledModels: ModelId[];
  defaultChannelOrder: Channel[];
  channelOrderByModel: Partial<Record<ModelId, Channel[]>>;
  overrides: Record<ModelId, OverrideDraft>;
};

type QuotaDraft = {
  aiEnabled: boolean;
  allowVision: boolean;
  limitText: string;
  allowedModels: ModelId[];
};

type QuotaEditorState = {
  open: boolean;
  item: PlatformTeamAiQuotaItem;
  draft: QuotaDraft;
};

type QuotaQuery = { search: string; offset: number };

const PRESETS = PLATFORM_AI_CHANNEL_ORDER_PRESETS;
const TEAM_PAGE_LIMIT = 20;
const QUOTA_LIMIT_PRESETS = [0, 200, 500, 2000] as const;
const NOTICE_TIMEOUT_MS = 6000;

/* Button variant / size names follow the shared ui primitive vocabulary. */
function asButtonVariant(name: string): ButtonVariant {
  return name as ButtonVariant;
}

function asButtonSize(name: string): ButtonSize {
  return name as ButtonSize;
}

const BTN_PRIMARY = asButtonVariant('primary');
const BTN_SECONDARY = asButtonVariant('secondary');
const BTN_GHOST = asButtonVariant('ghost');
const BTN_SM = asButtonSize('sm');

/* ==========================================================================
   Pure helpers
   ========================================================================== */

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof PlatformSuperAdminError) return error.message;
  return fallback;
}

function overrideError(raw: string): string | null {
  try {
    validatePlatformModelOverrideInput(raw);
    return null;
  } catch (error) {
    return describeError(error, '模型标识符格式无效。');
  }
}

function fieldKey(id: ModelId, field: OverrideField): string {
  return `${id}:${field}`;
}

function mapModels<T>(fn: (id: ModelId) => T): Record<ModelId, T> {
  return Object.fromEntries(PLATFORM_AI_MODELS.map(id => [id, fn(id)])) as Record<ModelId, T>;
}

function findPreset(order: readonly Channel[] | undefined): PlatformAiChannelOrderPreset | undefined {
  if (!order || order.length === 0) return undefined;
  const key = channelOrderKey(order);
  return PRESETS.find(preset => channelOrderKey(preset.order) === key);
}

function presetByKey(key: string): PlatformAiChannelOrderPreset | undefined {
  return PRESETS.find(preset => preset.key === key);
}

function isPresetKey(value: string): value is PresetKey {
  return PRESETS.some(preset => preset.key === value);
}

function channelLabel(channel: Channel): string {
  return channel === 'direct' ? '直连' : 'TokenRouter';
}

function describeOrder(order: readonly Channel[]): string {
  if (order.length === 0) return '无可用通道';
  return findPreset(order)?.shortLabel ?? order.map(channelLabel).join(' -> ');
}

function shortId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

function formatCount(value: number): string {
  return value.toLocaleString('zh-CN');
}

function formatYm(ym: string): string {
  const [year, month] = ym.split('-');
  if (!year || !month) return ym;
  return `${year} 年 ${Number(month)} 月`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function draftFromSettings(settings: PlatformAiSettings): RoutingDraft {
  const channelOrderByModel: Partial<Record<ModelId, Channel[]>> = {};
  for (const id of PLATFORM_AI_MODELS) {
    const order = settings.channelOrderByModel[id];
    if (order && order.length > 0) channelOrderByModel[id] = [...order];
  }
  return {
    modelOrder: [...settings.modelOrder],
    enabledModels: settings.modelOrder.filter(id => settings.enabledModels.includes(id)),
    defaultChannelOrder: [...settings.defaultChannelOrder],
    channelOrderByModel,
    overrides: mapModels(id => ({
      direct: settings.modelOverrides[id]?.directModel ?? '',
      tokenRouter: settings.modelOverrides[id]?.tokenRouterModel ?? '',
    })),
  };
}

function draftSignature(draft: RoutingDraft): string {
  return JSON.stringify({
    modelOrder: draft.modelOrder,
    enabled: PLATFORM_AI_MODELS.filter(id => draft.enabledModels.includes(id)),
    defaultOrder: channelOrderKey(draft.defaultChannelOrder),
    byModel: PLATFORM_AI_MODELS.map(id => {
      const order = draft.channelOrderByModel[id];
      return order && order.length > 0 ? channelOrderKey(order) : '';
    }),
    overrides: PLATFORM_AI_MODELS.map(id => [
      draft.overrides[id].direct.trim(),
      PLATFORM_AI_MODEL_META[id].supportsTokenRouter ? draft.overrides[id].tokenRouter.trim() : '',
    ]),
  });
}

function effectiveDraftOrder(draft: RoutingDraft, id: ModelId): Channel[] {
  const order = draft.channelOrderByModel[id] ?? draft.defaultChannelOrder;
  return PLATFORM_AI_MODEL_META[id].supportsTokenRouter
    ? [...order]
    : order.filter(channel => channel === 'direct');
}

function quotaDraftFrom(item: PlatformTeamAiQuotaItem): QuotaDraft {
  return {
    aiEnabled: item.aiEnabled,
    allowVision: item.allowVision,
    limitText: String(item.monthlyCallLimit),
    allowedModels: PLATFORM_AI_MODELS.filter(id => item.allowedModels.includes(id)),
  };
}

function parseLimit(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function quotaDraftChanged(item: PlatformTeamAiQuotaItem, draft: QuotaDraft): boolean {
  const limit = parseLimit(draft.limitText);
  if (limit === null) return true;
  const allowedA = PLATFORM_AI_MODELS.filter(id => item.allowedModels.includes(id)).join(',');
  const allowedB = PLATFORM_AI_MODELS.filter(id => draft.allowedModels.includes(id)).join(',');
  return item.aiEnabled !== draft.aiEnabled
    || item.allowVision !== draft.allowVision
    || item.monthlyCallLimit !== limit
    || allowedA !== allowedB;
}

function usagePercent(used: number, limit: number): number {
  if (limit <= 0) return used > 0 ? 100 : 0;
  return Math.min(100, Math.round((used / limit) * 100));
}

function usageTone(item: PlatformTeamAiQuotaItem): Tone {
  if (!item.aiEnabled) return 'neutral';
  if (item.monthlyCallLimit === 0) return item.usedCalls > 0 ? 'danger' : 'neutral';
  if (item.usedCalls >= item.monthlyCallLimit) return 'danger';
  if (item.usedCalls / item.monthlyCallLimit >= 0.8) return 'warn';
  return 'ok';
}

function directReadiness(readiness: PlatformChannelReadiness | undefined): { tone: Tone; label: string } {
  if (!readiness) return { tone: 'neutral', label: '未探测' };
  if (!readiness.keyConfigured) return { tone: 'warn', label: '未配置' };
  if (!readiness.routeValid) return { tone: 'danger', label: '异常' };
  return { tone: 'ok', label: '已配置' };
}

function tokenRouterReadiness(
  readiness: PlatformChannelReadiness | undefined,
  supported: boolean,
): { tone: Tone; label: string } {
  if (!supported) return { tone: 'neutral', label: '不支持' };
  if (!readiness) return { tone: 'neutral', label: '未探测' };
  if (!readiness.supported) return { tone: 'neutral', label: '不支持' };
  if (!readiness.keyConfigured) return { tone: 'warn', label: '未配置' };
  if (!readiness.routeValid) return { tone: 'danger', label: '异常' };
  return { tone: 'ok', label: '已配置' };
}

/* ==========================================================================
   Hook: global AI routing workbench
   ========================================================================== */

function useRoutingWorkbench(client: SupabaseClient, userId: string) {
  const [remote, setRemote] = useState<PlatformAiSettings | null>(null);
  const [base, setBase] = useState<PlatformAiSettings | null>(null);
  const [draft, setDraft] = useState<RoutingDraft | null>(null);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [probe, setProbe] = useState<PlatformChannelStatusResult | null>(null);
  const [probeLoading, setProbeLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  const loadCtrl = useRef<AbortController | null>(null);
  const probeCtrl = useRef<AbortController | null>(null);
  const saveCtrl = useRef<AbortController | null>(null);
  const dirtyRef = useRef(false);

  const baseSignature = useMemo(() => (base ? draftSignature(draftFromSettings(base)) : ''), [base]);
  const dirty = useMemo(
    () => draft !== null && base !== null && draftSignature(draft) !== baseSignature,
    [draft, base, baseSignature],
  );

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const reload = useCallback(async (mode: 'replace' | 'keep-draft') => {
    if (saveCtrl.current) return;
    loadCtrl.current?.abort();
    const ctrl = new AbortController();
    loadCtrl.current = ctrl;
    setLoadState(prev => (prev === 'ready' || prev === 'refreshing' ? 'refreshing' : 'loading'));
    setLoadError(null);
    try {
      const settings = await loadPlatformAiSettings(client, userId, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setRemote(settings);
      if (mode === 'replace' || !dirtyRef.current) {
        setBase(settings);
        setDraft(draftFromSettings(settings));
        setFieldErrors({});
        setConflict(false);
        setSaveError(null);
      }
      setLoadState('ready');
    } catch (error) {
      if (ctrl.signal.aborted) return;
      setLoadError(describeError(error, '暂时无法读取全局 AI 通道配置，请检查网络后重试。'));
      setLoadState(prev => (prev === 'refreshing' ? 'ready' : 'error'));
    } finally {
      if (loadCtrl.current === ctrl) loadCtrl.current = null;
    }
  }, [client, userId]);

  const refreshProbe = useCallback(async () => {
    probeCtrl.current?.abort();
    const ctrl = new AbortController();
    probeCtrl.current = ctrl;
    setProbeLoading(true);
    try {
      const result = await fetchPlatformAiChannelStatus(client, userId, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setProbe(result);
    } catch {
      if (ctrl.signal.aborted) return;
      setProbe({
        available: false,
        reason: '通道探测请求未能完成，已降级为仅数据库治理模式。',
      });
    } finally {
      if (probeCtrl.current === ctrl) {
        probeCtrl.current = null;
        setProbeLoading(false);
      }
    }
  }, [client, userId]);

  useEffect(() => {
    void reload('replace');
    void refreshProbe();
    return () => {
      loadCtrl.current?.abort();
      probeCtrl.current?.abort();
      saveCtrl.current?.abort();
    };
  }, [reload, refreshProbe]);

  const mutate = useCallback((fn: (current: RoutingDraft) => RoutingDraft) => {
    setDraft(prev => (prev ? fn(prev) : prev));
    setNotice(null);
    setSaveError(null);
  }, []);

  const moveModel = useCallback((id: ModelId, delta: -1 | 1) => {
    mutate(current => {
      const index = current.modelOrder.indexOf(id);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= current.modelOrder.length) return current;
      const next = [...current.modelOrder];
      const swap = next[target];
      if (swap === undefined) return current;
      next[target] = id;
      next[index] = swap;
      return {
        ...current,
        modelOrder: next,
        enabledModels: next.filter(model => current.enabledModels.includes(model)),
      };
    });
  }, [mutate]);

  const toggleEnabled = useCallback((id: ModelId) => {
    mutate(current => {
      const wasEnabled = current.enabledModels.includes(id);
      return {
        ...current,
        enabledModels: current.modelOrder.filter(model =>
          model === id ? !wasEnabled : current.enabledModels.includes(model)),
      };
    });
  }, [mutate]);

  const setDefaultOrder = useCallback((key: PresetKey) => {
    const preset = presetByKey(key);
    if (!preset) return;
    mutate(current => ({ ...current, defaultChannelOrder: [...preset.order] }));
  }, [mutate]);

  const setChannelOverride = useCallback((id: ModelId, key: PresetKey | 'inherit') => {
    mutate(current => {
      const next: Partial<Record<ModelId, Channel[]>> = { ...current.channelOrderByModel };
      if (key === 'inherit') {
        delete next[id];
      } else {
        const preset = presetByKey(key);
        if (!preset) return current;
        next[id] = [...preset.order];
      }
      return { ...current, channelOrderByModel: next };
    });
  }, [mutate]);

  const setOverride = useCallback((id: ModelId, field: OverrideField, value: string) => {
    mutate(current => {
      const slot = current.overrides[id];
      const updated: OverrideDraft = field === 'direct'
        ? { ...slot, direct: value }
        : { ...slot, tokenRouter: value };
      return { ...current, overrides: { ...current.overrides, [id]: updated } };
    });
    setFieldErrors(prev => {
      const key = fieldKey(id, field);
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, [mutate]);

  const validateField = useCallback((id: ModelId, field: OverrideField) => {
    if (!draft) return;
    if (field === 'tokenRouter' && !PLATFORM_AI_MODEL_META[id].supportsTokenRouter) return;
    const raw = field === 'direct' ? draft.overrides[id].direct : draft.overrides[id].tokenRouter;
    const message = overrideError(raw);
    setFieldErrors(prev => {
      const key = fieldKey(id, field);
      const next = { ...prev };
      if (message) next[key] = message;
      else delete next[key];
      return next;
    });
  }, [draft]);

  const resetDraft = useCallback(() => {
    if (!base) return;
    setDraft(draftFromSettings(base));
    setFieldErrors({});
    setSaveError(null);
    setNotice(null);
  }, [base]);

  const adoptRemote = useCallback(() => {
    if (!remote) return;
    setBase(remote);
    setDraft(draftFromSettings(remote));
    setFieldErrors({});
    setSaveError(null);
    setConflict(false);
  }, [remote]);

  const save = useCallback(async () => {
    if (!draft || !base || saveCtrl.current) return;

    const errors: FieldErrors = {};
    const modelOverrides: Partial<Record<ModelId, PlatformAiModelOverride>> = {};
    for (const id of PLATFORM_AI_MODELS) {
      const meta = PLATFORM_AI_MODEL_META[id];
      const slot = draft.overrides[id];
      const directError = overrideError(slot.direct);
      if (directError) errors[fieldKey(id, 'direct')] = directError;
      const tokenRouterError = meta.supportsTokenRouter ? overrideError(slot.tokenRouter) : null;
      if (tokenRouterError) errors[fieldKey(id, 'tokenRouter')] = tokenRouterError;
      const direct = slot.direct.trim();
      const tokenRouter = meta.supportsTokenRouter ? slot.tokenRouter.trim() : '';
      if (direct || tokenRouter) {
        modelOverrides[id] = {
          ...(direct ? { directModel: direct } : {}),
          ...(tokenRouter ? { tokenRouterModel: tokenRouter } : {}),
        };
      }
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setSaveError('部分模型覆盖格式无效，请修正标红字段后再保存。');
      return;
    }

    // A refresh that started before this write can only describe the old version.
    loadCtrl.current?.abort();
    loadCtrl.current = null;
    setLoadState('ready');
    const ctrl = new AbortController();
    saveCtrl.current = ctrl;
    setSaving(true);
    setSaveError(null);
    setConflict(false);
    setNotice(null);
    try {
      const saved = await savePlatformAiSettings(client, userId, {
        expectedVersion: base.version,
        modelOrder: draft.modelOrder,
        enabledModels: draft.modelOrder.filter(id => draft.enabledModels.includes(id)),
        defaultChannelOrder: draft.defaultChannelOrder,
        channelOrderByModel: draft.channelOrderByModel,
        modelOverrides,
      }, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setRemote(saved);
      setBase(saved);
      setDraft(draftFromSettings(saved));
      setFieldErrors({});
      setNotice(`全局路由配置已保存，当前生效版本 v${saved.version}。`);
      void refreshProbe();
    } catch (error) {
      if (ctrl.signal.aborted) return;
      if (isPlatformSuperAdminConflictError(error)) {
        setConflict(true);
      } else {
        setSaveError(describeError(error, '保存全局 AI 通道配置失败，请稍后重试。'));
      }
    } finally {
      if (saveCtrl.current === ctrl) {
        saveCtrl.current = null;
        setSaving(false);
      }
    }
  }, [client, userId, draft, base, refreshProbe]);

  const refresh = useCallback(() => {
    void reload('keep-draft');
    void refreshProbe();
  }, [reload, refreshProbe]);

  const reloadLatest = useCallback(() => {
    void reload('replace');
    void refreshProbe();
  }, [reload, refreshProbe]);

  const remoteAhead = remote !== null && base !== null && remote.version !== base.version;

  return {
    remote,
    base,
    draft,
    dirty,
    remoteAhead,
    loadState,
    loadError,
    probe,
    probeLoading,
    saving,
    saveError,
    conflict,
    notice,
    fieldErrors,
    moveModel,
    toggleEnabled,
    setDefaultOrder,
    setChannelOverride,
    setOverride,
    validateField,
    resetDraft,
    adoptRemote,
    save,
    refresh,
    reloadLatest,
    refreshProbe,
  };
}

type RoutingWorkbenchModel = ReturnType<typeof useRoutingWorkbench>;

/* ==========================================================================
   Hook: team AI quota workbench
   ========================================================================== */

function useQuotaWorkbench(client: SupabaseClient, userId: string, active: boolean) {
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState<QuotaQuery>({ search: '', offset: 0 });
  const [reloadTick, setReloadTick] = useState(0);
  const [page, setPage] = useState<PlatformTeamAiQuotaPage | null>(null);
  const [loadState, setLoadState] = useState<LoadState>('idle');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editor, setEditor] = useState<QuotaEditorState | null>(null);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorRefetching, setEditorRefetching] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [editorConflict, setEditorConflict] = useState(false);
  const [editorNotice, setEditorNotice] = useState<string | null>(null);
  const editorCtrl = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!active) return undefined;
    const ctrl = new AbortController();
    setLoadState(prev => (prev === 'ready' || prev === 'refreshing' ? 'refreshing' : 'loading'));
    setLoadError(null);
    listPlatformTeamAiQuotas(
      client,
      userId,
      { search: query.search, limit: TEAM_PAGE_LIMIT, offset: query.offset },
      ctrl.signal,
    )
      .then(result => {
        if (ctrl.signal.aborted) return;
        if (result.items.length === 0 && query.offset > 0 && result.total > 0) {
          const lastOffset = Math.floor((result.total - 1) / TEAM_PAGE_LIMIT) * TEAM_PAGE_LIMIT;
          setQuery(prev => ({ ...prev, offset: Math.max(0, lastOffset) }));
          return;
        }
        setPage(result);
        setLoadState('ready');
      })
      .catch((error: unknown) => {
        if (ctrl.signal.aborted) return;
        setLoadError(describeError(error, '暂时无法读取团队 AI 配额列表，请稍后重试。'));
        setLoadState(prev => (prev === 'refreshing' ? 'ready' : 'error'));
      });
    return () => ctrl.abort();
  }, [active, client, userId, query, reloadTick]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => () => editorCtrl.current?.abort(), []);

  const reload = useCallback(() => setReloadTick(tick => tick + 1), []);

  const submitSearch = useCallback(() => {
    setQuery({ search: searchInput.trim(), offset: 0 });
  }, [searchInput]);

  const clearSearch = useCallback(() => {
    setSearchInput('');
    setQuery(prev => (prev.search ? { search: '', offset: 0 } : prev));
  }, []);

  const goPage = useCallback((delta: -1 | 1) => {
    setQuery(prev => ({ ...prev, offset: Math.max(0, prev.offset + delta * TEAM_PAGE_LIMIT) }));
  }, []);

  const replaceRow = useCallback((item: PlatformTeamAiQuotaItem) => {
    setPage(prev => (prev
      ? { ...prev, items: prev.items.map(row => (row.teamId === item.teamId ? item : row)) }
      : prev));
  }, []);

  const openEditor = useCallback((item: PlatformTeamAiQuotaItem) => {
    editorCtrl.current?.abort();
    editorCtrl.current = null;
    setEditor({ open: true, item, draft: quotaDraftFrom(item) });
    setEditorSaving(false);
    setEditorRefetching(false);
    setEditorError(null);
    setEditorConflict(false);
    setEditorNotice(null);
  }, []);

  const closeEditor = useCallback(() => {
    if (editorSaving) return;
    editorCtrl.current?.abort();
    editorCtrl.current = null;
    setEditorRefetching(false);
    setEditor(prev => (prev ? { ...prev, open: false } : prev));
  }, [editorSaving]);

  const updateDraft = useCallback((patch: Partial<QuotaDraft>) => {
    setEditor(prev => (prev ? { ...prev, draft: { ...prev.draft, ...patch } } : prev));
    setEditorError(null);
    setEditorNotice(null);
  }, []);

  const toggleAllowedModel = useCallback((id: ModelId) => {
    setEditor(prev => {
      if (!prev) return prev;
      const on = prev.draft.allowedModels.includes(id);
      const allowedModels = PLATFORM_AI_MODELS.filter(model =>
        model === id ? !on : prev.draft.allowedModels.includes(model));
      return { ...prev, draft: { ...prev.draft, allowedModels } };
    });
    setEditorError(null);
    setEditorNotice(null);
  }, []);

  const saveEditor = useCallback(async () => {
    if (!editor || editorSaving || editorRefetching) return;
    const limit = parseLimit(editor.draft.limitText);
    if (limit === null) {
      setEditorError('月度调用上限须为不小于 0 的整数。');
      return;
    }
    editorCtrl.current?.abort();
    const ctrl = new AbortController();
    editorCtrl.current = ctrl;
    setEditorSaving(true);
    setEditorError(null);
    setEditorConflict(false);
    setEditorNotice(null);
    try {
      const saved = await savePlatformTeamAiQuota(client, userId, {
        teamId: editor.item.teamId,
        expectedVersion: editor.item.version,
        aiEnabled: editor.draft.aiEnabled,
        allowedModels: PLATFORM_AI_MODELS.filter(id => editor.draft.allowedModels.includes(id)),
        allowVision: editor.draft.allowVision,
        monthlyCallLimit: limit,
      }, ctrl.signal);
      if (ctrl.signal.aborted) return;
      replaceRow(saved);
      setEditor(prev => (prev ? { ...prev, open: false, item: saved, draft: quotaDraftFrom(saved) } : prev));
      setNotice(`已更新「${saved.teamName || '未命名团队'}」的 AI 配额（v${saved.version}）。`);
    } catch (error) {
      if (ctrl.signal.aborted) return;
      if (isPlatformSuperAdminConflictError(error)) {
        setEditorConflict(true);
      } else {
        setEditorError(describeError(error, '保存团队 AI 配额失败，请稍后重试。'));
      }
    } finally {
      if (editorCtrl.current === ctrl) {
        editorCtrl.current = null;
        setEditorSaving(false);
      }
    }
  }, [client, userId, editor, editorSaving, editorRefetching, replaceRow]);

  const refetchEditor = useCallback(async () => {
    if (!editor || editorSaving) return;
    const teamId = editor.item.teamId;
    editorCtrl.current?.abort();
    const ctrl = new AbortController();
    editorCtrl.current = ctrl;
    setEditorRefetching(true);
    setEditorError(null);
    setEditorNotice(null);
    try {
      const result = await listPlatformTeamAiQuotas(client, userId, { search: teamId, limit: 5, offset: 0 }, ctrl.signal);
      if (ctrl.signal.aborted) return;
      const latest = result.items.find(row => row.teamId === teamId);
      if (!latest) {
        setEditorError('未能找到该团队的最新配额记录，请关闭编辑器后刷新列表。');
        return;
      }
      replaceRow(latest);
      setEditor(prev => (prev && prev.item.teamId === teamId
        ? { ...prev, item: latest, draft: quotaDraftFrom(latest) }
        : prev));
      setEditorConflict(false);
      setEditorNotice(`已载入最新配额（${latest.hasCustomQuota ? `v${latest.version}` : '默认'}），请确认后重新保存。`);
    } catch (error) {
      if (ctrl.signal.aborted) return;
      setEditorError(describeError(error, '重新拉取团队配额失败，请稍后重试。'));
    } finally {
      if (editorCtrl.current === ctrl) {
        editorCtrl.current = null;
        setEditorRefetching(false);
      }
    }
  }, [client, userId, editor, editorSaving, replaceRow]);

  return {
    searchInput,
    setSearchInput,
    query,
    page,
    loadState,
    loadError,
    notice,
    dismissNotice: () => setNotice(null),
    reload,
    submitSearch,
    clearSearch,
    goPage,
    editor,
    editorSaving,
    editorRefetching,
    editorError,
    editorConflict,
    editorNotice,
    openEditor,
    closeEditor,
    updateDraft,
    toggleAllowedModel,
    saveEditor,
    refetchEditor,
  };
}

type QuotaWorkbenchModel = ReturnType<typeof useQuotaWorkbench>;

/* ==========================================================================
   Small presentational atoms
   ========================================================================== */

function Badge({
  tone = 'neutral',
  icon,
  title,
  children,
}: {
  tone?: Tone | undefined;
  icon?: ReactNode;
  title?: string | undefined;
  children: ReactNode;
}) {
  return (
    <span className="psa-badge" data-tone={tone} title={title}>
      {icon}
      <span className="psa-badge__text">{children}</span>
    </span>
  );
}

function Banner({
  tone,
  icon,
  title,
  children,
  actions,
  live = 'polite',
}: {
  tone: Tone;
  icon: ReactNode;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  live?: 'polite' | 'assertive' | undefined;
}) {
  return (
    <div className="psa-banner" data-tone={tone} role={live === 'assertive' ? 'alert' : 'status'}>
      <span className="psa-banner__icon" aria-hidden="true">{icon}</span>
      <div className="psa-banner__body">
        {title ? <strong className="psa-banner__title">{title}</strong> : null}
        {children ? <div className="psa-banner__text">{children}</div> : null}
      </div>
      {actions ? <div className="psa-banner__actions">{actions}</div> : null}
    </div>
  );
}

function Switch({
  checked,
  label,
  onChange,
  disabled,
  showLabel = false,
}: {
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
  disabled?: boolean | undefined;
  showLabel?: boolean | undefined;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={showLabel ? undefined : label}
      className="psa-switch"
      data-checked={checked ? 'true' : 'false'}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="psa-switch__track" aria-hidden="true">
        <span className="psa-switch__thumb" />
      </span>
      {showLabel ? <span className="psa-switch__label">{label}</span> : null}
    </button>
  );
}

function IdChip({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
    } catch {
      /* Clipboard unavailable (insecure context or denied) – full ID stays visible in the tooltip. */
    }
  };

  return (
    <button
      type="button"
      className="psa-idchip ui-mono"
      title={`团队 ID：${id}（点击复制）`}
      aria-label={copied ? '团队 ID 已复制' : `复制团队 ID ${id}`}
      onClick={() => void copy()}
    >
      <span>{shortId(id)}</span>
      {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
    </button>
  );
}

function UsageMeter({ item }: { item: PlatformTeamAiQuotaItem }) {
  const percent = usagePercent(item.usedCalls, item.monthlyCallLimit);
  const tone = usageTone(item);
  return (
    <div className="psa-usage" data-tone={tone}>
      <div className="psa-usage__nums">
        <span className="ui-num psa-usage__ratio">
          {formatCount(item.usedCalls)}
          <span className="psa-usage__sep"> / </span>
          {formatCount(item.monthlyCallLimit)}
        </span>
        <span className="ui-num psa-usage__pct">{item.monthlyCallLimit > 0 ? `${percent}%` : '上限 0'}</span>
      </div>
      <div
        className="psa-usage__track"
        role="progressbar"
        aria-label="当月 AI 调用用量"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`已用 ${item.usedCalls} 次，上限 ${item.monthlyCallLimit} 次`}
      >
        <span className="psa-usage__bar" style={{ width: `${percent}%` }} />
      </div>
      <span className="psa-usage__remain">
        剩余 <span className="ui-num">{formatCount(item.remainingCalls)}</span> 次
      </span>
    </div>
  );
}

/* ==========================================================================
   Header
   ========================================================================== */

function PanelHeader({
  titleId,
  routing,
  refreshing,
  onRefresh,
  userId,
}: {
  titleId: string;
  routing: RoutingWorkbenchModel;
  refreshing: boolean;
  onRefresh: () => void;
  userId: string;
}) {
  const { remote, probe, probeLoading, dirty } = routing;

  let probeBadge: ReactNode;
  if (probeLoading && !probe) {
    probeBadge = <Badge tone="neutral" icon={<RefreshCw size={12} className="psa-spin" aria-hidden="true" />}>通道探测中</Badge>;
  } else if (!probe) {
    probeBadge = <Badge tone="neutral">通道未探测</Badge>;
  } else if (probe.available) {
    probeBadge = <Badge tone="ok" icon={<ShieldCheck size={12} aria-hidden="true" />}>通道探测在线</Badge>;
  } else {
    probeBadge = <Badge tone="warn" icon={<ShieldAlert size={12} aria-hidden="true" />} title={probe.reason}>通道探测未就绪</Badge>;
  }

  const updatedBy = remote?.updatedBy
    ? (remote.updatedBy === userId ? '你' : shortId(remote.updatedBy))
    : null;

  return (
    <header className="psa-header">
      <div className="psa-header__titles">
        <span className="psa-eyebrow">
          <ShieldCheck size={13} aria-hidden="true" />
          平台治理
        </span>
        <h1 id={titleId} className="psa-title">平台超管控制台</h1>
        <p className="psa-lede">
          仅后端授权的平台超管可见。全局 AI 路由与团队配额治理均带版本乐观锁，提交时校验版本，防止多人相互覆盖。
        </p>
      </div>
      <div className="psa-header__aside">
        <dl className="psa-overview">
          <div className="psa-overview__item">
            <dt>全局生效版本</dt>
            <dd className="ui-num psa-overview__version">{remote ? `v${remote.version}` : '—'}</dd>
          </div>
          <div className="psa-overview__item">
            <dt>最近更新</dt>
            <dd className="ui-num">
              {remote ? formatDateTime(remote.updatedAt) : '—'}
              {updatedBy ? <span className="psa-overview__by">· {updatedBy}</span> : null}
            </dd>
          </div>
        </dl>
        <div className="psa-header__badges">
          {probeBadge}
          {dirty ? <Badge tone="warn">路由草稿未保存</Badge> : null}
        </div>
        <Button
          type="button"
          variant={BTN_SECONDARY}
          size={BTN_SM}
          onClick={onRefresh}
          disabled={refreshing}
          title="重新读取全局配置、通道探测与团队列表（不会覆盖未保存的路由草稿）"
        >
          <RefreshCw size={14} className={cx(refreshing && 'psa-spin')} aria-hidden="true" />
          刷新
        </Button>
      </div>
    </header>
  );
}

/* ==========================================================================
   Routing workbench
   ========================================================================== */

function ProbeStrip({ routing }: { routing: RoutingWorkbenchModel }) {
  const { probe, probeLoading, refreshProbe } = routing;
  const retry = (
    <Button
      type="button"
      variant={BTN_GHOST}
      size={BTN_SM}
      onClick={() => void refreshProbe()}
      disabled={probeLoading}
    >
      <RefreshCw size={13} className={cx(probeLoading && 'psa-spin')} aria-hidden="true" />
      重新探测
    </Button>
  );

  if (!probe) {
    return (
      <Banner tone="neutral" icon={<RefreshCw size={15} className="psa-spin" />}>
        正在探测边缘函数的通道就绪状态…
      </Banner>
    );
  }

  if (!probe.available) {
    return (
      <Banner tone="info" icon={<Info size={15} />} title="通道探测未就绪" actions={retry}>
        {probe.reason} 数据库中的路由配置仍可正常读取、编辑与保存。
      </Banner>
    );
  }

  const enabledSlots = probe.slots.filter(slot => slot.enabled);
  const readySlots = enabledSlots.filter(slot => slot.activeChannel !== null);

  return (
    <div className="psa-probe">
      <div className="psa-probe__main">
        <span className="psa-probe__label">
          <KeyRound size={14} aria-hidden="true" />
          TokenRouter 全局密钥
        </span>
        <Badge tone={probe.tokenRouterKeyConfigured ? 'ok' : 'warn'}>
          {probe.tokenRouterKeyConfigured ? '已配置' : '未配置'}
        </Badge>
        <span className="psa-probe__divider" aria-hidden="true" />
        <span className="psa-probe__label">已启用槽位可路由</span>
        <Badge tone={readySlots.length === enabledSlots.length ? 'ok' : 'warn'}>
          <span className="ui-num">{readySlots.length} / {enabledSlots.length}</span>
        </Badge>
      </div>
      <div className="psa-probe__aside">
        <span className="psa-probe__hint">仅返回布尔就绪状态，不含任何密钥内容</span>
        {retry}
      </div>
    </div>
  );
}

function PresetPicker({
  value,
  disabled,
  onChange,
}: {
  value: readonly Channel[];
  disabled: boolean;
  onChange: (key: PresetKey) => void;
}) {
  const selected = findPreset(value)?.key;

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let delta = 0;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') delta = 1;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') delta = -1;
    else return;
    event.preventDefault();
    const nextIndex = (index + delta + PRESETS.length) % PRESETS.length;
    const next = PRESETS[nextIndex];
    if (!next) return;
    onChange(next.key);
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    buttons?.[nextIndex]?.focus();
  };

  return (
    <div className="psa-preset-grid" role="radiogroup" aria-label="全局默认通道优先级">
      {PRESETS.map((preset, index) => {
        const checked = preset.key === selected;
        return (
          <button
            key={preset.key}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked || (!selected && index === 0) ? 0 : -1}
            className="psa-preset"
            data-checked={checked ? 'true' : 'false'}
            disabled={disabled}
            onClick={() => onChange(preset.key)}
            onKeyDown={event => onKeyDown(event, index)}
          >
            <span className="psa-preset__radio" aria-hidden="true" />
            <span className="psa-preset__text">
              <strong className="psa-preset__title">{preset.shortLabel}</strong>
              <small className="psa-preset__desc">{preset.label}</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function SlotCard({
  id,
  index,
  total,
  routing,
}: {
  id: ModelId;
  index: number;
  total: number;
  routing: RoutingWorkbenchModel;
}) {
  const uid = useId();
  const { draft, probe, saving, fieldErrors } = routing;
  if (!draft) return null;

  const meta = PLATFORM_AI_MODEL_META[id];
  const enabled = draft.enabledModels.includes(id);
  const slotProbe: PlatformSlotReadiness | undefined = probe && probe.available
    ? probe.slots.find(slot => slot.id === id)
    : undefined;
  const directState = directReadiness(slotProbe?.direct);
  const tokenRouterState = tokenRouterReadiness(slotProbe?.tokenrouter, meta.supportsTokenRouter);

  const overrideOrder = draft.channelOrderByModel[id];
  const overridePreset = findPreset(overrideOrder);
  const selectValue = overridePreset?.key ?? 'inherit';
  const effectiveOrder = effectiveDraftOrder(draft, id);
  const defaultPreset = findPreset(draft.defaultChannelOrder);

  let activeBadge: ReactNode;
  if (probe && probe.available && slotProbe) {
    activeBadge = slotProbe.activeChannel
      ? <Badge tone="accent">实时主通道 · {channelLabel(slotProbe.activeChannel)}</Badge>
      : <Badge tone={slotProbe.enabled ? 'danger' : 'neutral'}>实时主通道 · 无可用</Badge>;
  } else {
    const primary = effectiveOrder[0];
    activeBadge = primary
      ? <Badge tone="neutral" title="通道探测未就绪，按草稿配置推算">预期主通道 · {channelLabel(primary)}</Badge>
      : <Badge tone="danger">无可用通道</Badge>;
  }

  const directKey = fieldKey(id, 'direct');
  const tokenRouterKey = fieldKey(id, 'tokenRouter');
  const directError: string | undefined = fieldErrors[directKey];
  const tokenRouterError: string | undefined = fieldErrors[tokenRouterKey];

  return (
    <li className="psa-slot" data-enabled={enabled ? 'true' : 'false'}>
      <div className="psa-slot__rank">
        <span className="psa-slot__index ui-num">#{index + 1}</span>
        <div className="psa-slot__moves">
          <Button
            type="button"
            variant={BTN_GHOST}
            size={BTN_SM}
            aria-label={`将 ${meta.label} 上移`}
            title="上移"
            disabled={saving || index === 0}
            onClick={() => routing.moveModel(id, -1)}
          >
            <ArrowUp size={14} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant={BTN_GHOST}
            size={BTN_SM}
            aria-label={`将 ${meta.label} 下移`}
            title="下移"
            disabled={saving || index === total - 1}
            onClick={() => routing.moveModel(id, 1)}
          >
            <ArrowDown size={14} aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="psa-slot__main">
        <div className="psa-slot__head">
          <div className="psa-slot__identity">
            <div className="psa-slot__name-row">
              <strong className="psa-slot__name">{meta.label}</strong>
              <span className="psa-slot__id ui-mono">{id}</span>
              {meta.supportsVision ? (
                <Badge tone="neutral" icon={<Eye size={11} aria-hidden="true" />}>视觉</Badge>
              ) : null}
            </div>
            <p className="psa-slot__hint">{meta.providerHint}</p>
          </div>
          <div className="psa-slot__toggle">
            <span className="psa-slot__toggle-label" data-on={enabled ? 'true' : 'false'}>
              {enabled ? '全局启用' : '全局停用'}
            </span>
            <Switch
              checked={enabled}
              label={`${meta.label} 全局启用`}
              disabled={saving}
              onChange={() => routing.toggleEnabled(id)}
            />
          </div>
        </div>

        <div className="psa-slot__badges">
          <Badge tone={directState.tone} title={slotProbe?.direct.effectiveModel ?? undefined}>直连 · {directState.label}</Badge>
          <Badge tone={tokenRouterState.tone} title={slotProbe?.tokenrouter.effectiveModel ?? undefined}>
            TokenRouter · {tokenRouterState.label}
          </Badge>
          {activeBadge}
          {routing.base?.version === 1 && slotProbe && (
            <span className="psa-slot__route">部署顺序 <span className="psa-slot__route-value">{describeOrder(slotProbe.effectiveChannelOrder)}</span></span>
          )}
          <span className="psa-slot__route">
            草稿路由 <span className="psa-slot__route-value">{describeOrder(effectiveOrder)}</span>
            {overrideOrder ? <span className="psa-slot__route-tag">单独覆写</span> : null}
          </span>
        </div>

        <div className="psa-slot__fields">
          <label className="psa-field" htmlFor={`${uid}-order`}>
            <span className="psa-field__label">通道优先级</span>
            <select
              id={`${uid}-order`}
              className="psa-select"
              value={selectValue}
              disabled={saving}
              onChange={event => {
                const value = event.target.value;
                routing.setChannelOverride(id, isPresetKey(value) ? value : 'inherit');
              }}
            >
              <option value="inherit">
                跟随全局默认（{defaultPreset?.shortLabel ?? describeOrder(draft.defaultChannelOrder)}）
              </option>
              {PRESETS.map(preset => {
                const usesTokenRouter = preset.order.includes('tokenrouter');
                const unsupported = !meta.supportsTokenRouter && usesTokenRouter;
                const suffix = unsupported
                  ? (preset.key === 'tokenrouter_only' ? '（不支持 TokenRouter）' : '（TokenRouter 段将跳过）')
                  : '';
                return (
                  <option
                    key={preset.key}
                    value={preset.key}
                    disabled={!meta.supportsTokenRouter && preset.key === 'tokenrouter_only' && selectValue !== preset.key}
                  >
                    {preset.shortLabel}{suffix}
                  </option>
                );
              })}
            </select>
            {!meta.supportsTokenRouter ? (
              <span className="psa-field__hint">该模型不支持 TokenRouter，仅走直连。</span>
            ) : null}
          </label>

          <label className="psa-field" htmlFor={`${uid}-direct`}>
            <span className="psa-field__label">直连模型覆盖</span>
            <input
              id={`${uid}-direct`}
              className="psa-input ui-mono"
              type="text"
              spellCheck={false}
              autoComplete="off"
              value={draft.overrides[id].direct}
              placeholder={meta.defaultDirectModel}
              disabled={saving}
              aria-invalid={directError ? true : undefined}
              aria-describedby={`${uid}-direct-help`}
              onChange={event => routing.setOverride(id, 'direct', event.target.value)}
              onBlur={() => routing.validateField(id, 'direct')}
            />
            {directError ? (
              <span id={`${uid}-direct-help`} className="psa-field__error" role="alert">{directError}</span>
            ) : (
              <span id={`${uid}-direct-help`} className="psa-field__hint">
                留空使用环境变量或默认模型
                {slotProbe?.direct.effectiveModel
                  ? <>（实时：<span className="ui-mono">{slotProbe.direct.effectiveModel}</span>）</>
                  : null}
              </span>
            )}
          </label>

          <label className="psa-field" htmlFor={`${uid}-tr`}>
            <span className="psa-field__label">TokenRouter 模型覆盖</span>
            <input
              id={`${uid}-tr`}
              className="psa-input ui-mono"
              type="text"
              spellCheck={false}
              autoComplete="off"
              value={meta.supportsTokenRouter ? draft.overrides[id].tokenRouter : ''}
              placeholder={meta.defaultTokenRouterModel ?? '仅直连，不适用'}
              disabled={saving || !meta.supportsTokenRouter}
              aria-invalid={tokenRouterError ? true : undefined}
              aria-describedby={`${uid}-tr-help`}
              onChange={event => routing.setOverride(id, 'tokenRouter', event.target.value)}
              onBlur={() => routing.validateField(id, 'tokenRouter')}
            />
            {tokenRouterError ? (
              <span id={`${uid}-tr-help`} className="psa-field__error" role="alert">{tokenRouterError}</span>
            ) : (
              <span id={`${uid}-tr-help`} className="psa-field__hint">
                {meta.supportsTokenRouter ? (
                  <>
                    留空使用环境变量或默认模型
                    {slotProbe?.tokenrouter.effectiveModel
                      ? <>（实时：<span className="ui-mono">{slotProbe.tokenrouter.effectiveModel}</span>）</>
                      : null}
                  </>
                ) : '该槽位仅直连，TokenRouter 覆盖不可用。'}
              </span>
            )}
          </label>
        </div>
      </div>
    </li>
  );
}

function RoutingSkeleton() {
  return (
    <div className="psa-workbench" aria-busy="true" aria-label="正在载入全局 AI 通道配置">
      <div className="psa-skeleton psa-skeleton--strip" />
      <div className="psa-skeleton psa-skeleton--block" />
      <div className="psa-skeleton psa-skeleton--card" />
      <div className="psa-skeleton psa-skeleton--card" />
    </div>
  );
}

function RoutingWorkbench({ routing }: { routing: RoutingWorkbenchModel }) {
  const { draft, base, remote, loadState, loadError, saving, conflict, dirty, remoteAhead } = routing;

  if (!draft || !base) {
    if (loadState === 'loading' || loadState === 'refreshing') return <RoutingSkeleton />;
    return (
      <div className="psa-workbench">
        <Banner
          tone="danger"
          icon={<ShieldAlert size={15} />}
          title="无法载入全局 AI 通道配置"
          live="assertive"
          actions={(
            <Button type="button" variant={BTN_SECONDARY} size={BTN_SM} onClick={routing.reloadLatest}>
              <RefreshCw size={13} aria-hidden="true" />
              重试
            </Button>
          )}
        >
          {loadError ?? '请稍后重试。'}
        </Banner>
      </div>
    );
  }

  const noneEnabled = draft.enabledModels.length === 0;

  return (
    <div className="psa-workbench">
      <ProbeStrip routing={routing} />

      {loadError ? (
        <Banner tone="warn" icon={<ShieldAlert size={15} />} title="刷新失败">
          {loadError} 当前显示的是上次成功载入的配置。
        </Banner>
      ) : null}

      {conflict ? (
        <Banner
          tone="danger"
          icon={<ShieldAlert size={15} />}
          live="assertive"
          title="保存被拒绝：配置已被其他超管更新"
          actions={(
            <Button
              type="button"
              variant={BTN_PRIMARY}
              size={BTN_SM}
              onClick={routing.reloadLatest}
              disabled={loadState === 'refreshing' || loadState === 'loading'}
            >
              <RefreshCw
                size={13}
                className={cx((loadState === 'refreshing' || loadState === 'loading') && 'psa-spin')}
                aria-hidden="true"
              />
              重新载入最新配置
            </Button>
          )}
        >
          你的草稿基于 <span className="ui-num">v{base.version}</span>，远端已有更新版本。为避免静默覆盖，本次未写入。
          重新载入会用远端最新版本替换本地草稿，请记下需要的改动后再次调整。
        </Banner>
      ) : null}

      {!conflict && remoteAhead && remote ? (
        <Banner
          tone="warn"
          icon={<Info size={15} />}
          title={`远端已更新至 v${remote.version}`}
          actions={(
            <Button type="button" variant={BTN_SECONDARY} size={BTN_SM} onClick={routing.adoptRemote} disabled={saving}>
              放弃草稿并载入 v{remote.version}
            </Button>
          )}
        >
          你的草稿仍基于 <span className="ui-num">v{base.version}</span>，直接保存会因版本冲突被拒绝。
        </Banner>
      ) : null}

      {noneEnabled ? (
        <Banner tone="warn" icon={<Power size={15} />} title="全部模型已停用">
          保存后将全局停用所有 AI 填单模型，各团队的 AI 填单请求都会被拒绝。可作为紧急总闸使用。
        </Banner>
      ) : null}

      <section className="psa-section" aria-labelledby="psa-default-order-title">
        <div className="psa-section__head">
          <div>
            <h2 id="psa-default-order-title" className="psa-section__title">全局默认通道优先级</h2>
            <p className="psa-section__hint">未单独覆写的槽位按此顺序尝试上游；不支持 TokenRouter 的槽位自动只走直连。</p>
            {base.version === 1 && <p className="psa-section__hint">首次保存前沿用部署环境的通道顺序，实际顺序见通道探测。</p>}
          </div>
        </div>
        <PresetPicker
          value={draft.defaultChannelOrder}
          disabled={saving}
          onChange={routing.setDefaultOrder}
        />
      </section>

      <section className="psa-section" aria-labelledby="psa-slots-title">
        <div className="psa-section__head">
          <div>
            <h2 id="psa-slots-title" className="psa-section__title">模型槽位治理</h2>
            <p className="psa-section__hint">
              序号即全局模型顺序。启用状态、单槽位通道顺序与模型名称覆盖在保存后对所有团队生效。
            </p>
          </div>
          <span className="psa-section__meta">
            已启用 <span className="ui-num">{draft.enabledModels.length} / {draft.modelOrder.length}</span>
          </span>
        </div>
        <ol className="psa-slot-list">
          {draft.modelOrder.map((id, index) => (
            <SlotCard key={id} id={id} index={index} total={draft.modelOrder.length} routing={routing} />
          ))}
        </ol>
      </section>

      <div className="psa-actionbar" data-dirty={dirty ? 'true' : 'false'}>
        <div className="psa-actionbar__status" aria-live="polite">
          {routing.saveError ? (
            <span className="psa-actionbar__error">
              <ShieldAlert size={14} aria-hidden="true" />
              {routing.saveError}
            </span>
          ) : routing.notice ? (
            <span className="psa-actionbar__ok">
              <Check size={14} aria-hidden="true" />
              {routing.notice}
            </span>
          ) : dirty ? (
            <span className="psa-actionbar__dirty">
              <span className="psa-dot" aria-hidden="true" />
              有未保存的变更（基于 <span className="ui-num">v{base.version}</span>）
            </span>
          ) : (
            <span className="psa-actionbar__clean">
              草稿与 <span className="ui-num">v{base.version}</span> 一致
            </span>
          )}
        </div>
        <div className="psa-actionbar__buttons">
          <Button
            type="button"
            variant={BTN_SECONDARY}
            size={BTN_SM}
            onClick={routing.resetDraft}
            disabled={!dirty || saving}
          >
            <RotateCcw size={14} aria-hidden="true" />
            还原草稿
          </Button>
          <Button
            type="button"
            variant={BTN_PRIMARY}
            size={BTN_SM}
            onClick={() => void routing.save()}
            disabled={(!dirty && base.version !== 1) || saving || conflict}
          >
            {saving
              ? <RefreshCw size={14} className="psa-spin" aria-hidden="true" />
              : <Save size={14} aria-hidden="true" />}
            {saving ? '保存中…' : '保存全局路由配置'}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ==========================================================================
   Quota workbench
   ========================================================================== */

function AllowedModelTags({
  models,
  globalEnabled,
}: {
  models: readonly ModelId[];
  globalEnabled: readonly ModelId[] | null;
}) {
  if (models.length === 0) return <span className="psa-muted">未允许任何模型</span>;
  return (
    <ul className="psa-tags">
      {models.map(id => {
        const globallyOff = globalEnabled !== null && !globalEnabled.includes(id);
        return (
          <li
            key={id}
            className="psa-tag"
            data-off={globallyOff ? 'true' : 'false'}
            title={globallyOff ? '该模型已在全局停用，不会被调用' : PLATFORM_AI_MODEL_META[id].providerHint}
          >
            {PLATFORM_AI_MODEL_META[id].label}
          </li>
        );
      })}
    </ul>
  );
}

function QuotaRow({
  item,
  globalEnabled,
  onEdit,
}: {
  item: PlatformTeamAiQuotaItem;
  globalEnabled: readonly ModelId[] | null;
  onEdit: (item: PlatformTeamAiQuotaItem) => void;
}) {
  return (
    <tr className="psa-row" data-ai={item.aiEnabled ? 'on' : 'off'}>
      <td className="psa-cell psa-cell--team" data-label="团队">
        <div className="psa-team">
          <strong className="psa-team__name" title={item.teamName}>{item.teamName || '（未命名团队）'}</strong>
          <IdChip id={item.teamId} />
        </div>
      </td>
      <td className="psa-cell" data-label="规模">
        <div className="psa-scale">
          <span title="成员数">
            <Users size={13} aria-hidden="true" />
            <span className="ui-num">{formatCount(item.memberCount)}</span> 成员
          </span>
          <span title="活动数">
            <CalendarDays size={13} aria-hidden="true" />
            <span className="ui-num">{formatCount(item.eventCount)}</span> 活动
          </span>
        </div>
      </td>
      <td className="psa-cell" data-label="配额">
        {item.hasCustomQuota
          ? <Badge tone="accent" title={`最近更新：${formatDateTime(item.updatedAt)}`}><span className="ui-num">v{item.version}</span></Badge>
          : <Badge tone="neutral" title="尚未自定义，使用平台默认配额">默认</Badge>}
      </td>
      <td className="psa-cell" data-label="开关">
        <div className="psa-flags">
          <Badge tone={item.aiEnabled ? 'ok' : 'danger'} icon={<Power size={11} aria-hidden="true" />}>
            {item.aiEnabled ? 'AI 启用' : 'AI 已停用'}
          </Badge>
          <Badge
            tone={item.allowVision ? 'info' : 'neutral'}
            icon={item.allowVision ? <Eye size={11} aria-hidden="true" /> : <EyeOff size={11} aria-hidden="true" />}
          >
            读图视觉 {item.allowVision ? '开' : '关'}
          </Badge>
        </div>
      </td>
      <td className="psa-cell" data-label="允许模型">
        <AllowedModelTags models={item.allowedModels} globalEnabled={globalEnabled} />
      </td>
      <td className="psa-cell psa-cell--usage" data-label="当月用量">
        <UsageMeter item={item} />
      </td>
      <td className="psa-cell psa-cell--action" data-label="操作">
        <Button type="button" variant={BTN_SECONDARY} size={BTN_SM} onClick={() => onEdit(item)}>
          <Pencil size={13} aria-hidden="true" />
          编辑配额
        </Button>
      </td>
    </tr>
  );
}

function QuotaWorkbench({
  quota,
  globalSettings,
}: {
  quota: QuotaWorkbenchModel;
  globalSettings: PlatformAiSettings | null;
}) {
  const { page, loadState, loadError } = quota;
  const loading = loadState === 'loading' || loadState === 'refreshing' || loadState === 'idle';
  const limit = page?.limit ?? TEAM_PAGE_LIMIT;
  const offset = page?.offset ?? quota.query.offset;
  const total = page?.total ?? 0;
  const pageIndex = Math.floor(offset / limit) + 1;
  const pageCount = Math.max(1, Math.ceil(total / limit));
  const globalEnabled = globalSettings ? globalSettings.enabledModels : null;
  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = page ? offset + page.items.length : 0;

  return (
    <div className="psa-workbench">
      <div className="psa-toolbar">
        <form
          className="psa-search"
          role="search"
          onSubmit={event => {
            event.preventDefault();
            quota.submitSearch();
          }}
        >
          <div className="psa-search__field">
            <Search size={15} className="psa-search__icon" aria-hidden="true" />
            <input
              type="text"
              className="psa-input psa-search__input"
              value={quota.searchInput}
              placeholder="按团队名称或团队 UUID 检索"
              aria-label="按团队名称或团队 UUID 检索"
              enterKeyHint="search"
              spellCheck={false}
              autoComplete="off"
              onChange={event => quota.setSearchInput(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape' && quota.searchInput) {
                  event.preventDefault();
                  quota.clearSearch();
                }
              }}
            />
            {quota.searchInput ? (
              <button type="button" className="psa-search__clear" aria-label="清除检索" onClick={quota.clearSearch}>
                <X size={14} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <Button type="submit" variant={BTN_SECONDARY} size={BTN_SM}>检索</Button>
        </form>
        <div className="psa-toolbar__meta">
          <span className="psa-meta-chip">
            计费月份
            <strong className="ui-num">{page ? formatYm(page.usageYm) : '—'}</strong>
          </span>
          <span className="psa-meta-chip">
            团队总数
            <strong className="ui-num">{page ? formatCount(total) : '—'}</strong>
          </span>
          <Button
            type="button"
            variant={BTN_GHOST}
            size={BTN_SM}
            onClick={quota.reload}
            disabled={loadState === 'loading' || loadState === 'refreshing'}
          >
            <RefreshCw
              size={13}
              className={cx((loadState === 'loading' || loadState === 'refreshing') && 'psa-spin')}
              aria-hidden="true"
            />
            刷新
          </Button>
        </div>
      </div>

      {quota.query.search ? (
        <p className="psa-filter-note">
          当前检索：<span className="psa-filter-note__term">{quota.query.search}</span>
          <button type="button" className="psa-linkbtn" onClick={quota.clearSearch}>清除检索</button>
        </p>
      ) : null}

      {quota.notice ? (
        <Banner
          tone="ok"
          icon={<Check size={15} />}
          actions={(
            <button type="button" className="psa-iconbtn" aria-label="关闭提示" onClick={quota.dismissNotice}>
              <X size={14} aria-hidden="true" />
            </button>
          )}
        >
          {quota.notice}
        </Banner>
      ) : null}

      {loadError ? (
        <Banner
          tone={page ? 'warn' : 'danger'}
          icon={<ShieldAlert size={15} />}
          live="assertive"
          title={page ? '刷新失败，显示的是上次载入的数据' : '无法载入团队配额列表'}
          actions={(
            <Button type="button" variant={BTN_SECONDARY} size={BTN_SM} onClick={quota.reload}>
              重试
            </Button>
          )}
        >
          {loadError}
        </Banner>
      ) : null}

      {!page && loading ? (
        <div className="psa-table-wrap" aria-busy="true">
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="psa-skeleton psa-skeleton--row" />
          ))}
        </div>
      ) : null}

      {page && page.items.length === 0 ? (
        <div className="psa-empty">
          <Users size={20} aria-hidden="true" />
          <strong>{quota.query.search ? '没有匹配的团队' : '暂无团队'}</strong>
          <span>{quota.query.search ? '请尝试其他名称或完整的团队 UUID。' : '平台上尚未创建任何团队。'}</span>
        </div>
      ) : null}

      {page && page.items.length > 0 ? (
        <div className="psa-table-wrap" data-refreshing={loadState === 'refreshing' ? 'true' : 'false'} aria-busy={loadState === 'refreshing'}>
          <table className="psa-table">
            <caption className="psa-sr-only">团队 AI 配额列表</caption>
            <thead>
              <tr>
                <th scope="col">团队</th>
                <th scope="col">规模</th>
                <th scope="col">配额</th>
                <th scope="col">开关</th>
                <th scope="col">允许模型</th>
                <th scope="col">当月用量</th>
                <th scope="col"><span className="psa-sr-only">操作</span></th>
              </tr>
            </thead>
            <tbody>
              {page.items.map(item => (
                <QuotaRow key={item.teamId} item={item} globalEnabled={globalEnabled} onEdit={quota.openEditor} />
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {page && total > 0 ? (
        <nav className="psa-pager" aria-label="团队列表翻页">
          <span className="psa-pager__info">
            第 <span className="ui-num">{rangeStart}–{rangeEnd}</span> 条，共 <span className="ui-num">{formatCount(total)}</span> 个团队
          </span>
          <div className="psa-pager__buttons">
            <Button
              type="button"
              variant={BTN_SECONDARY}
              size={BTN_SM}
              onClick={() => quota.goPage(-1)}
              disabled={loading || offset === 0}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              上一页
            </Button>
            <span className="psa-pager__page ui-num">{pageIndex} / {pageCount}</span>
            <Button
              type="button"
              variant={BTN_SECONDARY}
              size={BTN_SM}
              onClick={() => quota.goPage(1)}
              disabled={loading || offset + limit >= total}
            >
              下一页
              <ChevronRight size={14} aria-hidden="true" />
            </Button>
          </div>
        </nav>
      ) : null}
    </div>
  );
}

/* ==========================================================================
   Quota editor dialog
   ========================================================================== */

function QuotaEditorDialog({
  quota,
  globalSettings,
}: {
  quota: QuotaWorkbenchModel;
  globalSettings: PlatformAiSettings | null;
}) {
  const uid = useId();
  const { editor, editorSaving, editorRefetching, editorConflict } = quota;
  const open = editor?.open ?? false;
  const locked = editorSaving || editorRefetching;

  const limitValue = editor ? parseLimit(editor.draft.limitText) : null;
  const changed = editor ? quotaDraftChanged(editor.item, editor.draft) : false;
  const modelOrder: readonly ModelId[] = globalSettings?.modelOrder ?? PLATFORM_AI_MODELS;

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) quota.closeEditor();
      }}
    >
      <DialogContent size="lg" scene="crisp" className="psa-dialog">
        {editor ? (
          <>
            <DialogHeader>
              <DialogTitle>编辑团队 AI 配额</DialogTitle>
              <DialogDescription>
                {editor.item.teamName || '（未命名团队）'} · 配额版本
                {' '}
                {editor.item.hasCustomQuota ? `v${editor.item.version}` : '默认（尚未自定义）'}
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <div className="psa-editor">
                <div className="psa-editor__meta">
                  <IdChip id={editor.item.teamId} />
                  <span className="psa-meta-chip">
                    <Users size={12} aria-hidden="true" />
                    <span className="ui-num">{formatCount(editor.item.memberCount)}</span> 成员
                  </span>
                  <span className="psa-meta-chip">
                    <CalendarDays size={12} aria-hidden="true" />
                    <span className="ui-num">{formatCount(editor.item.eventCount)}</span> 活动
                  </span>
                </div>

                {editorConflict ? (
                  <Banner
                    tone="danger"
                    icon={<ShieldAlert size={15} />}
                    live="assertive"
                    title="保存被拒绝：该团队配额已被其他超管更新"
                    actions={(
                      <Button
                        type="button"
                        variant={BTN_PRIMARY}
                        size={BTN_SM}
                        onClick={() => void quota.refetchEditor()}
                        disabled={locked}
                      >
                        <RefreshCw size={13} className={cx(editorRefetching && 'psa-spin')} aria-hidden="true" />
                        重新拉取最新配额
                      </Button>
                    )}
                  >
                    当前编辑基于{editor.item.hasCustomQuota ? ` v${editor.item.version}` : '默认配额'}，为避免覆盖他人改动，本次未写入。
                    重新拉取会以最新版本替换下方字段。
                  </Banner>
                ) : null}

                {quota.editorError ? (
                  <Banner tone="danger" icon={<ShieldAlert size={15} />} live="assertive">
                    {quota.editorError}
                  </Banner>
                ) : null}

                {quota.editorNotice ? (
                  <Banner tone="info" icon={<Info size={15} />}>{quota.editorNotice}</Banner>
                ) : null}

                <div className="psa-editor__group">
                  <div className="psa-editor__row">
                    <div className="psa-editor__row-text">
                      <strong>AI 填单总开关</strong>
                      <small>停用后该团队所有 AI 填单请求都会被拒绝，其余配置保留。</small>
                    </div>
                    <Switch
                      checked={editor.draft.aiEnabled}
                      label="AI 填单总开关"
                      disabled={locked}
                      onChange={next => quota.updateDraft({ aiEnabled: next })}
                    />
                  </div>
                  <div className="psa-editor__row">
                    <div className="psa-editor__row-text">
                      <strong>允许图片视觉解析</strong>
                      <small>关闭后该团队只能提交文本，不能上传图片交给模型识别。</small>
                    </div>
                    <Switch
                      checked={editor.draft.allowVision}
                      label="允许图片视觉解析"
                      disabled={locked}
                      onChange={next => quota.updateDraft({ allowVision: next })}
                    />
                  </div>
                </div>

                <div className="psa-editor__section">
                  <label className="psa-field" htmlFor={`${uid}-limit`}>
                    <span className="psa-field__label">月度调用上限</span>
                    <span className="psa-limit">
                      <input
                        id={`${uid}-limit`}
                        className="psa-input ui-num psa-limit__input"
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        value={editor.draft.limitText}
                        disabled={locked}
                        aria-invalid={limitValue === null ? true : undefined}
                        onChange={event => quota.updateDraft({
                          limitText: event.target.value.replace(/[^\d]/g, '').slice(0, 9),
                        })}
                      />
                      <span className="psa-limit__unit">次 / 月</span>
                    </span>
                  </label>
                  <div className="psa-quick" role="group" aria-label="常用上限">
                    {QUOTA_LIMIT_PRESETS.map(value => (
                      <button
                        key={value}
                        type="button"
                        className="psa-quick__item ui-num"
                        data-active={limitValue === value ? 'true' : 'false'}
                        disabled={locked}
                        onClick={() => quota.updateDraft({ limitText: String(value) })}
                      >
                        {formatCount(value)}
                      </button>
                    ))}
                  </div>
                  {limitValue === null ? (
                    <span className="psa-field__error" role="alert">请输入不小于 0 的整数。</span>
                  ) : limitValue === 0 ? (
                    <span className="psa-field__hint psa-field__hint--warn">上限为 0 时本月不再允许任何 AI 调用。</span>
                  ) : limitValue < editor.item.usedCalls ? (
                    <span className="psa-field__hint psa-field__hint--warn">
                      新上限低于本月已用的 <span className="ui-num">{formatCount(editor.item.usedCalls)}</span> 次，本月剩余将为 0。
                    </span>
                  ) : (
                    <span className="psa-field__hint">
                      保存后本月剩余约 <span className="ui-num">{formatCount(limitValue - editor.item.usedCalls)}</span> 次。
                    </span>
                  )}
                </div>

                <fieldset className="psa-editor__section psa-fieldset" disabled={locked}>
                  <legend className="psa-field__label">允许使用的模型</legend>
                  <div className="psa-check-grid">
                    {modelOrder.map(id => {
                      const meta = PLATFORM_AI_MODEL_META[id];
                      const checked = editor.draft.allowedModels.includes(id);
                      const globallyOff = globalSettings !== null && !globalSettings.enabledModels.includes(id);
                      return (
                        <label key={id} className="psa-check" data-checked={checked ? 'true' : 'false'}>
                          <input
                            type="checkbox"
                            className="psa-check__input"
                            checked={checked}
                            onChange={() => quota.toggleAllowedModel(id)}
                          />
                          <span className="psa-check__box" aria-hidden="true">
                            {checked ? <Check size={12} /> : null}
                          </span>
                          <span className="psa-check__text">
                            <strong>{meta.label}</strong>
                            <small>
                              {globallyOff
                                ? '全局已停用：勾选后在全局重新启用前也不会被调用'
                                : globalSettings ? '全局已启用' : meta.providerHint}
                            </small>
                          </span>
                          {globallyOff ? <Badge tone="warn">全局停用</Badge> : null}
                        </label>
                      );
                    })}
                  </div>
                  {editor.draft.allowedModels.length === 0 ? (
                    <span className="psa-field__hint psa-field__hint--warn">未允许任何模型，等同于该团队无法使用 AI 填单。</span>
                  ) : null}
                </fieldset>

                <div className="psa-editor__usage">
                  <Gauge size={16} aria-hidden="true" />
                  <div>
                    <strong>
                      {formatYm(editor.item.usageYm)}已用
                      {' '}
                      <span className="ui-num">{formatCount(editor.item.usedCalls)}</span>
                      {' '}
                      次
                    </strong>
                    <small>
                      保存配置不会清空当月已用次数；团队正常的 AI 调用只累计用量，不会改变配额版本号。
                    </small>
                  </div>
                </div>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant={BTN_SECONDARY}
                size={BTN_SM}
                onClick={quota.closeEditor}
                disabled={editorSaving}
              >
                取消
              </Button>
              <Button
                type="button"
                variant={BTN_PRIMARY}
                size={BTN_SM}
                onClick={() => void quota.saveEditor()}
                disabled={locked || editorConflict || !changed || limitValue === null}
              >
                {editorSaving
                  ? <RefreshCw size={14} className="psa-spin" aria-hidden="true" />
                  : <Save size={14} aria-hidden="true" />}
                {editorSaving ? '保存中…' : '保存配额'}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/* ==========================================================================
   Root panel
   ========================================================================== */

export default function PlatformSuperAdminPanel({ client, userId, onBusyChange }: PlatformSuperAdminPanelProps) {
  const titleId = useId();
  const [tab, setTab] = useState<WorkbenchTab>('routing');
  const [quotaActivated, setQuotaActivated] = useState(false);

  const routing = useRoutingWorkbench(client, userId);
  const quota = useQuotaWorkbench(client, userId, quotaActivated);

  /* Only saves report busy so list fetching never blocks the surrounding workspace. */
  const busy = routing.saving || quota.editorSaving;
  const onBusyRef = useRef(onBusyChange);
  const lastBusyRef = useRef(false);

  useEffect(() => {
    onBusyRef.current = onBusyChange;
  }, [onBusyChange]);

  useEffect(() => {
    if (lastBusyRef.current === busy) return;
    lastBusyRef.current = busy;
    onBusyRef.current?.(busy);
  }, [busy]);

  useEffect(() => () => {
    if (lastBusyRef.current) {
      lastBusyRef.current = false;
      onBusyRef.current?.(false);
    }
  }, []);

  const handleTabChange = (value: unknown) => {
    const next: WorkbenchTab = value === 'quota' ? 'quota' : 'routing';
    setTab(next);
    if (next === 'quota') setQuotaActivated(true);
  };

  const refreshing = routing.loadState === 'loading'
    || routing.saving
    || routing.loadState === 'refreshing'
    || routing.probeLoading
    || (quotaActivated && (quota.loadState === 'loading' || quota.loadState === 'refreshing'));

  const refreshAll = () => {
    routing.refresh();
    if (quotaActivated) quota.reload();
  };

  return (
    <section
      data-ui-root=""
      data-ui-scene="crisp"
      className="psa-root"
      aria-labelledby={titleId}
    >
      <PanelHeader
        titleId={titleId}
        routing={routing}
        refreshing={refreshing}
        onRefresh={refreshAll}
        userId={userId}
      />

      <Tabs scene="crisp" value={tab} onValueChange={handleTabChange}>
        <div className="psa-tabs-bar">
          <TabsList>
            <TabsTrigger value="routing">
              <Route size={15} aria-hidden="true" />
              全局 AI 通道路由工作台
              {routing.dirty ? (
                <>
                  <span className="psa-dot" aria-hidden="true" />
                  <span className="psa-sr-only">（有未保存草稿）</span>
                </>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="quota">
              <Gauge size={15} aria-hidden="true" />
              团队 AI 配额管理
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="routing">
          <RoutingWorkbench routing={routing} />
        </TabsContent>
        <TabsContent value="quota">
          <QuotaWorkbench quota={quota} globalSettings={routing.remote} />
        </TabsContent>
      </Tabs>

      <QuotaEditorDialog quota={quota} globalSettings={routing.remote} />
    </section>
  );
}
