import { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { type PlatformAiSettings, type PlatformChannelStatusResult, loadPlatformAiSettings, fetchPlatformAiChannelStatus, PLATFORM_AI_MODEL_META, type PlatformAiModelOverride, PLATFORM_AI_MODELS, savePlatformAiSettings, isPlatformSuperAdminConflictError } from '../../lib/platform-super-admin.ts';
import { type RoutingDraft, type LoadState, type FieldErrors, draftSignature, draftFromSettings, NOTICE_TIMEOUT_MS, describeError, type ModelId, type PresetKey, presetByKey, type Channel, type OverrideField, type OverrideDraft, fieldKey, overrideError } from './model.ts';

/* ==========================================================================
   Hook: global AI routing workbench
   ========================================================================== */

export function useRoutingWorkbench(client: SupabaseClient, userId: string) {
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

export type RoutingWorkbenchModel = ReturnType<typeof useRoutingWorkbench>;
