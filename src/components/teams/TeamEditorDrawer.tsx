import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AlertTriangle, Check, RefreshCw, RotateCcw } from 'lucide-react';
import type { AccessSettingsDraftCache } from '../../lib/access-passphrases.ts';
import { clipboardHasImage, extractClipboardImageFiles, shouldRouteDrawerPaste } from '../../lib/image-drop-routing.ts';
import type { TeamCreateAttempt } from '../../lib/team-attempt.ts';
import {
  describeTeamEditorError, draftFromTeamProfile, emptyTeamEditorDraft, getTeamEditorTabs, isTeamEditorDraftDirty,
  isTeamEditorTabId, isTeamProfileConflict, resolveTeamUiPermissions, shouldBlockEditorClose, toSaveTeamProfileInput,
  type TeamEditorDraft, type TeamEditorMode, type TeamEditorTabId,
} from '../../lib/team-editor-flow.ts';
import { loadTeamProfile, TEAM_BIO_MAX, validateTeamProfileDraft, type TeamProfile } from '../../lib/team-profile.ts';
import { useTeamAssets } from '../../lib/useTeamAssets.ts';
import type { TeamRow } from '../../lib/workspace-selection.ts';
import {
  Button, Dialog, DialogCompactHeader, DialogContent, DialogDescription, DialogScrollBody, DialogStickyFooter,
  DialogTabsBar, DialogTitle, Tabs, TabsContent, TabsList, TabsTrigger,
} from '../../ui/index.ts';
import { AccessSettingsEditor } from '../AccessSettingsEditor.tsx';
import { MarkdownModeToggle, SafeMarkdown, type MarkdownEditorMode } from '../SafeMarkdown.tsx';
import TeamBannerTab from './TeamBannerTab.tsx';
import TeamBasicTab from './TeamBasicTab.tsx';
import { TeamGalleryEditor } from './TeamGalleryEditor.tsx';
import { isCreateProfileDraftValid, isTeamSlugDraftValid, readPendingTeamAttempt, submitTeamCreate, submitTeamEdit } from './team-create-submit.ts';
import { useObjectUrl } from './useObjectUrls.ts';
import { useTeamBannerIntake } from './useTeamBannerIntake.ts';
import '../access-passphrases.css';
import './team-editor.css';

const DualAspectBannerCropDialog = lazy(() => import('../directory/DualAspectBannerCropDialog.tsx'));
const TEXT_ENTRY = 'input, textarea, [contenteditable]:not([contenteditable="false"])';
type PasteHandler = (files: File[]) => void;
type CreatedTeam = { teamId: string; duplicate: boolean; profileSaved: boolean };

export interface TeamEditorDrawerProps {
  open: boolean;
  mode: TeamEditorMode;
  client: SupabaseClient;
  userId: string;
  /** Required in `edit` mode. */
  team?: TeamRow | null | undefined;
  initialTab?: TeamEditorTabId | undefined;
  defaultDisplayName?: string | undefined;
  /** Shared with the team members page so unsaved passphrase drafts survive navigation. */
  accessSettingsDraftCache: AccessSettingsDraftCache;
  /** Unverified create attempt restored by the page; reused so the server sees the same operation. */
  pendingAttempt?: TeamCreateAttempt | null | undefined;
  onOpenChange: (open: boolean) => void;
  onCreated?: ((result: { teamId: string; duplicate: boolean; profileSaved: boolean }) => void) | undefined;
  onSaved?: ((profile: TeamProfile) => void) | undefined;
  onPassphraseSaved?: (() => void) | undefined;
  onAccessDraftChange?: ((dirty: boolean) => void) | undefined;
  onBusyChange?: ((busy: boolean) => void) | undefined;
}

export default function TeamEditorDrawer(props: TeamEditorDrawerProps) {
  if (!props.open || (props.mode === 'edit' && !props.team)) return null;
  return <TeamEditorSession key={`${props.mode}:${props.userId}:${props.team?.id ?? 'new'}`} {...props} />;
}

function TeamEditorSession({
  mode, client, userId, team, initialTab, defaultDisplayName = '', accessSettingsDraftCache, pendingAttempt,
  onOpenChange, onCreated, onSaved, onPassphraseSaved, onAccessDraftChange, onBusyChange,
}: TeamEditorDrawerProps) {
  const permissions = team ? resolveTeamUiPermissions(team) : null;
  const tabs = useMemo(() => getTeamEditorTabs(mode).filter(tab => tab.id !== 'passphrase' || permissions?.canEditPassphrase),
    [mode, permissions?.canEditPassphrase]);
  const [tab, setTab] = useState<TeamEditorTabId>(() => tabs.some(item => item.id === initialTab) ? initialTab! : 'basic');
  const [attempt, setAttempt] = useState<TeamCreateAttempt | null>(() =>
    mode === 'create' ? pendingAttempt ?? readPendingTeamAttempt(userId) : null);
  const [baseline, setBaseline] = useState<TeamEditorDraft>(() => emptyTeamEditorDraft('', defaultDisplayName));
  const [draft, setDraft] = useState<TeamEditorDraft>(() => attempt
    ? emptyTeamEditorDraft(attempt.input.teamName, attempt.input.displayName) : emptyTeamEditorDraft('', defaultDisplayName));
  const [profile, setProfile] = useState<TeamProfile>();
  const [loading, setLoading] = useState(mode === 'edit');
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(attempt ? '已恢复上次尚未核对的团队创建进度。重试会核对上次提交，不会重复建立同名团队。' : '');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [created, setCreated] = useState<{ teamId: string; duplicate: boolean } | null>(null);
  // Team created but the follow-up banner save failed: the drawer stays open only to explain that.
  const [finished, setFinished] = useState<CreatedTeam | null>(null);
  const [passphraseDirty, setPassphraseDirty] = useState(false);
  const [accessBusy, setAccessBusy] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [bioMode, setBioMode] = useState<MarkdownEditorMode>('edit');
  const [viewerOpen, setViewerOpen] = useState(false);
  const bannerIntake = useTeamBannerIntake();
  const { crop, decoding } = bannerIntake;
  const controller = useRef(new AbortController());
  const callbacks = useRef({ onBusyChange, onAccessDraftChange });
  callbacks.current = { onBusyChange, onAccessDraftChange };
  const pasteHandlers = useRef<Partial<Record<TeamEditorTabId, PasteHandler>>>({});
  const pasteRegistrars = useMemo(() => {
    const slot = (id: TeamEditorTabId) => (handler: PasteHandler | null) => { pasteHandlers.current[id] = handler ?? undefined; };
    return { basic: slot('basic'), banner: slot('banner'), gallery: slot('gallery') };
  }, []);

  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    return () => { current.abort(); callbacks.current.onBusyChange?.(false); };
  }, []);
  const busy = saving || accessBusy || decoding;
  useEffect(() => { callbacks.current.onBusyChange?.(busy); }, [busy]);

  // Keyed by id: a background workspace refresh hands over a new TeamRow object but must not wipe the draft.
  const teamId = team?.id;
  useEffect(() => {
    if (mode !== 'edit' || !teamId) return;
    const request = new AbortController();
    setLoading(true); setError('');
    loadTeamProfile(client, userId, teamId, request.signal).then(next => {
      if (request.signal.aborted) return;
      const base = draftFromTeamProfile(next);
      setConflict(false); setProfile(next); setBaseline(base); setDraft(base);
    }).catch(cause => {
      if (!request.signal.aborted) setError(describeTeamEditorError(cause, '团队档案暂时无法读取。'));
    }).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [mode, client, userId, teamId, reload]);

  const remotePaths = useMemo(() => profile ? [profile.iconPath, profile.bannerPath, ...profile.gallery.map(item => item.path)] : [], [profile]);
  const signed = useTeamAssets(client, userId, remotePaths);
  const localIcon = useObjectUrl(draft.iconFile);
  const localBanner = useObjectUrl(draft.bannerFile);
  const iconUrl = draft.iconFile ? localIcon : draft.iconPath ? signed.get(draft.iconPath) : undefined;
  const bannerUrl = draft.bannerFile ? localBanner : draft.bannerPath ? signed.get(draft.bannerPath) : undefined;
  const profileDirty = isTeamEditorDraftDirty(draft, baseline);
  const locked = saving || Boolean(finished) || (mode === 'edit' && (loading || !profile));
  const identityLocked = mode === 'create' && (Boolean(attempt) || Boolean(created));

  const patch = useCallback((next: Partial<TeamEditorDraft>) => {
    setDraft(current => ({ ...current, ...next }));
    setNotice(''); setConfirmClose(false);
  }, []);

  function handlePassphraseDraft(dirty: boolean) {
    setPassphraseDirty(dirty);
    callbacks.current.onAccessDraftChange?.(dirty);
    if (!dirty) setConfirmClose(false);
  }

  function requestClose() {
    if (saving || decoding || accessBusy) return;
    if (crop || viewerOpen) return;
    if (finished) { finishCreate(finished); return; }
    if (shouldBlockEditorClose({ profileDirty: profileDirty || Boolean(created), passphraseDirty })) { setConfirmClose(true); return; }
    onOpenChange(false);
  }

  function discardAndClose() {
    if (passphraseDirty && team) accessSettingsDraftCache.remove(userId, team.id, null);
    callbacks.current.onAccessDraftChange?.(false);
    if (created) onCreated?.({ ...created, profileSaved: false });
    onOpenChange(false);
  }

  async function saveEdit() {
    if (!team || !profile || saving) return;
    if (!draft.name.trim()) { setError('请填写团队名称。'); setTab('basic'); return; }
    if (!isTeamSlugDraftValid(draft.slug)) { setError('团队短路径需为 3–32 位小写字母、数字或连字符，且不能使用系统保留词。'); setTab('basic'); return; }
    const input = toSaveTeamProfileInput(draft, team.id, profile.revision, draft.name.trim() !== profile.teamName);
    if (!validateTeamProfileDraft(input).ok) { setError('团队档案有字段超出限制，请核对后重试。'); return; }
    setSaving(true); setError(''); setNotice(''); setConflict(false);
    try {
      const outcome = await submitTeamEdit({ client, userId, teamId: team.id, profile, draft, baseline, signal: controller.current.signal });
      if (controller.current.signal.aborted) return;
      if (!outcome.ok) {
        if (outcome.profile) {
          const partialBase = draftFromTeamProfile(outcome.profile);
          setProfile(outcome.profile); setBaseline(partialBase); setDraft({ ...partialBase, slug: draft.slug }); onSaved?.(outcome.profile);
        }
        setConflict(outcome.stage === 'profile' && isTeamProfileConflict(outcome.error));
        setError(outcome.stage === 'profile' && isTeamProfileConflict(outcome.error)
          ? '团队档案已被其他成员更新。请重新读取最新档案后再修改。'
          : describeTeamEditorError(outcome.error, outcome.stage === 'slug' ? '团队短路径尚未确认保存，请重试。' : '团队档案尚未确认保存，请重试。'));
        if (outcome.stage === 'slug') setTab('basic');
        return;
      }
      const base = draftFromTeamProfile(outcome.profile);
      setProfile(outcome.profile); setBaseline(base); setDraft(base);
      setNotice('团队档案已保存。');
      onSaved?.(outcome.profile);
    } finally {
      if (!controller.current.signal.aborted) setSaving(false);
    }
  }

  async function saveCreate() {
    if (saving) return;
    if (!isCreateProfileDraftValid(draft)) { setError('团队档案有字段超出限制，请核对后重试。'); return; }
    setSaving(true); setError(''); setNotice('');
    try {
      const outcome = await submitTeamCreate({ client, userId, draft, attempt, created, signal: controller.current.signal });
      if (controller.current.signal.aborted) return;
      if (outcome.kind === 'restored') {
        setAttempt(outcome.attempt);
        patch({ name: outcome.attempt.input.teamName, displayName: outcome.attempt.input.displayName });
        setError(outcome.message);
      } else if (outcome.kind === 'blocked') {
        setError(outcome.message);
      } else if (outcome.kind === 'create_failed') {
        setAttempt(outcome.attempt); setError(outcome.message);
      } else if (outcome.kind === 'profile_failed') {
        setAttempt(null); setCreated({ teamId: outcome.teamId, duplicate: outcome.duplicate }); setError(outcome.message);
      } else {
        setAttempt(null);
        const result = { teamId: outcome.teamId, duplicate: outcome.duplicate, profileSaved: outcome.profileSaved };
        if (outcome.bannerError) { setCreated(null); setFinished(result); setError(outcome.bannerError); }
        else finishCreate(result);
      }
    } finally {
      if (!controller.current.signal.aborted) setSaving(false);
    }
  }

  function finishCreate(result: CreatedTeam) {
    callbacks.current.onAccessDraftChange?.(false);
    onCreated?.(result);
    onOpenChange(false);
  }

  // Image pastes anywhere in the drawer go to the active tab; text fields keep mixed text + image clipboards as text.
  function routePaste(event: ClipboardEvent<HTMLDivElement>) {
    const data = event.clipboardData;
    const inTextField = event.target instanceof Element && event.target.closest(TEXT_ENTRY) !== null;
    const hasImage = clipboardHasImage(data) && !(inTextField && data.types.includes('text/plain'));
    if (!shouldRouteDrawerPaste({ tab, defaultPrevented: event.isDefaultPrevented(), hasImage })) return;
    const handler = pasteHandlers.current[tab];
    if (!handler || locked || decoding || crop || viewerOpen) return;
    event.preventDefault();
    handler(extractClipboardImageFiles(data));
  }

  const title = mode === 'create' ? '创建团队' : `编辑团队 · ${profile?.teamName ?? team?.name ?? ''}`;
  const primaryLabel = mode === 'edit' ? (saving ? '正在保存…' : '保存团队档案')
    : finished ? '完成'
      : created ? (saving ? '正在保存档案…' : '仅重试保存团队档案')
        : saving ? '正在创建…' : attempt ? '核对上次创建' : '建立团队';

  return (
    <Dialog open onOpenChange={next => { if (!next) requestClose(); }}>
      <DialogContent size="xl" scrollable fixedHeight className="team-editor-popup" closeLabel="关闭团队编辑" onPaste={routePaste}>
        <DialogCompactHeader className="team-editor-head">
          <DialogTitle className="team-editor-head-title">{title}</DialogTitle>
          <DialogDescription>
            {mode === 'create' ? '先建立团队，再补充品牌档案；图片在点击保存时才统一上传。' : '修改会在保存后同步到团队主页与「我的团队」卡片。'}
          </DialogDescription>
        </DialogCompactHeader>

        <Tabs value={tab} onValueChange={next => { if (isTeamEditorTabId(next)) setTab(next); }} className="flex min-h-0 flex-1 flex-col">
          <DialogTabsBar hideScrollbar className="team-editor-tabs">
            <TabsList variant="underline" className="border-b-0 flex-nowrap" aria-label="团队编辑分页">
              {tabs.map(item => (
                <TabsTrigger key={item.id} value={item.id}>
                  {item.label}
                  {item.id === 'passphrase' && passphraseDirty ? <span className="team-editor-tab-dot" aria-label="有未保存的修改" /> : null}
                </TabsTrigger>
              ))}
            </TabsList>
          </DialogTabsBar>

          <DialogScrollBody hideScrollbar className="team-editor-body">
            {error ? (
              <p className="team-notice" data-tone="error" role="alert" style={{ marginBottom: 12 }}>
                <AlertTriangle size={14} aria-hidden="true" /><span>{error}</span>
              </p>
            ) : null}
            {notice ? <p className="team-notice" data-tone="ok" role="status" style={{ marginBottom: 12 }}><Check size={14} aria-hidden="true" />{notice}</p> : null}
            {mode === 'edit' && loading ? <p className="team-placeholder">正在读取团队档案…</p> : null}

            <TabsContent keepMounted value="basic" className="mt-0">
              <TeamBasicTab mode={mode} draft={draft} iconUrl={iconUrl} bannerUrl={bannerUrl} disabled={locked}
                identityLocked={identityLocked} onPatch={patch} registerPasteHandler={pasteRegistrars.basic}
                onPickBanner={mode === 'create' ? file => { void bannerIntake.pick(file); } : undefined}
                onRecropBanner={() => { if (bannerUrl) bannerIntake.recrop(); }} bannerDecoding={decoding} bannerError={bannerIntake.error} />
            </TabsContent>
            <TabsContent keepMounted value="bio" className="mt-0">
              <div className="team-editor-stack">
                <div className="team-inline">
                  <MarkdownModeToggle mode={bioMode} onModeChange={setBioMode} hint />
                  <span className="team-field-count ui-num" data-over={[...draft.bioMarkdown].length > TEAM_BIO_MAX ? 'true' : 'false'}>
                    {`${[...draft.bioMarkdown].length} / ${TEAM_BIO_MAX}`}
                  </span>
                </div>
                {bioMode === 'edit' ? (
                  <textarea className="team-input team-bio-input" value={draft.bioMarkdown} disabled={locked} aria-label="团队介绍（Markdown）"
                    placeholder={'## 跑摊说明\n- 集合时间与地点\n- 分工与联络方式'}
                    onChange={event => patch({ bioMarkdown: [...event.currentTarget.value].slice(0, TEAM_BIO_MAX).join('') })} />
                ) : (
                  <div className="team-bio-preview">
                    <SafeMarkdown content={draft.bioMarkdown} headingOffset={1}
                      emptyFallback={<p className="team-placeholder">还没有团队介绍。</p>} />
                  </div>
                )}
              </div>
            </TabsContent>
            <TabsContent keepMounted value="gallery" className="mt-0">
              <TeamGalleryEditor items={draft.gallery} assetUrls={signed} disabled={locked} onChange={gallery => patch({ gallery })}
                registerPasteHandler={pasteRegistrars.gallery} onViewerOpenChange={setViewerOpen} />
            </TabsContent>
            <TabsContent keepMounted value="banner" className="mt-0">
              <TeamBannerTab draft={draft} bannerUrl={bannerUrl} decoding={decoding} error={bannerIntake.error} disabled={locked}
                registerPasteHandler={pasteRegistrars.banner} onPickFile={file => { void bannerIntake.pick(file); }}
                onRecrop={() => { if (bannerUrl) bannerIntake.recrop(); }}
                onReset={() => patch({ bannerFile: null, bannerPath: null, bannerCrop: null })} />
            </TabsContent>
            {mode === 'edit' && team && permissions?.canEditPassphrase ? (
              <TabsContent keepMounted value="passphrase" className="mt-0">
                <p className="team-passphrase-intro">团队合言葉用于正式成员加入团队，在本页单独保存；未保存的输入在切换分页或离开页面后仍会保留。</p>
                <AccessSettingsEditor client={client} userId={userId} teamId={team.id} eventId={null}
                  name={profile?.teamName ?? team.name} teamSlug={profile?.slug ?? team.slug ?? null}
                  disabled={saving} draftCache={accessSettingsDraftCache} embedded
                  onBusyChange={setAccessBusy} onDraftChange={handlePassphraseDraft}
                  onSaved={() => { setNotice('团队合言葉已保存。'); onPassphraseSaved?.(); }} />
              </TabsContent>
            ) : null}
          </DialogScrollBody>
        </Tabs>

        <DialogStickyFooter>
          {confirmClose ? (
            <div className="team-editor-confirm" role="group" aria-label="确认关闭团队编辑">
              <span>{created ? '团队已建立，但团队档案尚未保存。关闭后可稍后在团队主页继续编辑。'
                : `有未保存的修改（${[profileDirty && '团队档案', passphraseDirty && '团队合言葉'].filter(Boolean).join('、')}），关闭后将丢失。`}</span>
              <Button variant="ghost" size="sm" scene="crisp" onClick={() => setConfirmClose(false)}>继续编辑</Button>
              <Button variant="danger" size="sm" scene="crisp" onClick={discardAndClose}>{created ? '稍后再编辑' : '放弃修改并关闭'}</Button>
            </div>
          ) : <>
            <span className="team-editor-footer-note">
              {tab === 'passphrase' ? '合言葉使用上方的独立保存按钮。' : finished ? '团队已建立，横幅未保存'
                : profileDirty ? '有未保存的修改' : mode === 'edit' ? '没有未保存的修改' : ''}
            </span>
            {conflict || (mode === 'edit' && !loading && !profile) ? (
              <Button variant="secondary" size="sm" scene="crisp" disabled={saving || loading} onClick={() => setReload(v => v + 1)}>
                <RefreshCw size={13} aria-hidden="true" />{conflict ? '重新读取最新档案' : '重试读取'}
              </Button>
            ) : null}
            {created ? (
              <Button variant="ghost" size="sm" scene="crisp" disabled={saving} onClick={discardAndClose}>
                <RotateCcw size={13} aria-hidden="true" />稍后再编辑
              </Button>
            ) : finished ? null : (
              <Button variant="ghost" size="sm" scene="crisp" disabled={saving || decoding || accessBusy} onClick={requestClose}>取消</Button>
            )}
            <Button variant="primary" size="sm" scene="crisp" loading={saving}
              disabled={finished ? false : locked || decoding || (mode === 'edit' && (!profileDirty || conflict))}
              onClick={() => { if (finished) finishCreate(finished); else void (mode === 'edit' ? saveEdit() : saveCreate()); }}>
              {primaryLabel}
            </Button>
          </>}
        </DialogStickyFooter>

        {crop ? (
          <Suspense fallback={null}>
            <DualAspectBannerCropDialog open source={crop.mode === 'new' ? crop.source : null}
              existingUrl={crop.mode === 'recrop' ? bannerUrl : undefined}
              bannerKey={draft.bannerPath ?? 'local-draft'} initialCrop={crop.mode === 'recrop' ? draft.bannerCrop : null}
              previewTitle={draft.name.trim() || '新团队'}
              onOpenChange={next => { if (!next) bannerIntake.close(); }}
              onConfirmNew={result => { patch({ bannerFile: result.file, bannerPath: null, bannerCrop: result.crop }); bannerIntake.close(); }}
              onConfirmRecrop={next => { patch({ bannerCrop: next }); bannerIntake.close(); }} />
          </Suspense>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
