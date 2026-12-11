import { useState, useRef, useEffect, useCallback } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { type PlatformTeamAiQuotaPage, listPlatformTeamAiQuotas, type PlatformTeamAiQuotaItem, PLATFORM_AI_MODELS, savePlatformTeamAiQuota, isPlatformSuperAdminConflictError } from '../../lib/platform-super-admin.ts';
import { type QuotaQuery, type LoadState, type QuotaEditorState, TEAM_PAGE_LIMIT, describeError, NOTICE_TIMEOUT_MS, quotaDraftFrom, type QuotaDraft, type ModelId, parseLimit } from './model.ts';

/* ==========================================================================
   Hook: team AI quota workbench
   ========================================================================== */

export function useQuotaWorkbench(client: SupabaseClient, userId: string, active: boolean) {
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
  const listCtrl = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!active) return undefined;
    const ctrl = new AbortController();
    listCtrl.current = ctrl;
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
      }).finally(() => {
        if (listCtrl.current === ctrl) listCtrl.current = null;
      });
    return () => {
      ctrl.abort();
      if (listCtrl.current === ctrl) listCtrl.current = null;
    };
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
    // A pending search/page snapshot may predate this confirmed revision.
    if (listCtrl.current) {
      listCtrl.current.abort();
      reload();
    }
    setPage(prev => (prev
      ? { ...prev, items: prev.items.map(row => (row.teamId === item.teamId ? item : row)) }
      : prev));
  }, [reload]);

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

export type QuotaWorkbenchModel = ReturnType<typeof useQuotaWorkbench>;
