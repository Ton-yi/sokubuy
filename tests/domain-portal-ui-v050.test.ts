import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  type CustomerPortalProfile,
  type CustomerPortalTypedIntakeLinkSummary,
} from '../src/lib/customer-portal.ts';
import type { TaskManagementScope } from '../src/lib/task-management.ts';

let server: ViteDevServer;
let presetBarMod: typeof import('../src/components/PortalPolicyPresetBar.tsx');
let managerMod: typeof import('../src/components/CustomerPortalIntakeManager.tsx');
let safeMarkdownMod: typeof import('../src/components/SafeMarkdown.tsx');

const SCOPE: TaskManagementScope = {
  client: {} as TaskManagementScope['client'],
  teamId: '00000000-0000-4000-8000-000000000001',
  eventId: '00000000-0000-4000-8000-000000000002',
  userId: '00000000-0000-4000-8000-000000000003',
};

const OTHER_EVENT_ID = '00000000-0000-4000-8000-0000000000ff';

function makeProfile(overrides: Partial<CustomerPortalProfile>): CustomerPortalProfile {
  return {
    profileId: '00000000-0000-4000-8000-000000000101',
    sourceEventId: SCOPE.eventId,
    sourceEventName: '当前活动',
    scopeKind: 'existing_customer',
    name: '默认设定档',
    description: '',
    isDefault: false,
    accessMode: 'editable',
    defaultExpiryDays: 14,
    expiryMode: 'days',
    expiryExactAt: null,
    allowRealtimeImport: true,
    cutoffLocked: false,
    showProductQuickPresets: true,
    fieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY },
    notice: { enabled: false, title: '', body: '', images: [], version: 1 },
    revision: 1,
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  presetBarMod = (await server.ssrLoadModule('/src/components/PortalPolicyPresetBar.tsx')) as
    typeof import('../src/components/PortalPolicyPresetBar.tsx');
  managerMod = (await server.ssrLoadModule('/src/components/CustomerPortalIntakeManager.tsx')) as
    typeof import('../src/components/CustomerPortalIntakeManager.tsx');
  safeMarkdownMod = (await server.ssrLoadModule('/src/components/SafeMarkdown.tsx')) as
    typeof import('../src/components/SafeMarkdown.tsx');
});

after(() => server.close());

test('PortalPolicyPresetBar strictly isolates existing_customer, new_customer, and public_intake presets', () => {
  const { PortalPolicyPresetBar } = presetBarMod;
  const profiles: CustomerPortalProfile[] = [
    makeProfile({ profileId: '00000000-0000-4000-8000-000000000101', scopeKind: 'existing_customer', name: '已有客户专属' }),
    makeProfile({ profileId: '00000000-0000-4000-8000-000000000102', scopeKind: 'new_customer', name: '新客户专属' }),
    makeProfile({ profileId: '00000000-0000-4000-8000-000000000103', scopeKind: 'public_intake', name: '公开母链接专属' }),
  ];

  const renderForScope = (scopeKind: 'existing_customer' | 'new_customer' | 'public_intake') =>
    renderToStaticMarkup(
      createElement(PortalPolicyPresetBar, {
        scope: SCOPE,
        scopeKind,
        profiles,
        selectedId: null,
        loadedPreset: null,
        mode: 'inherit',
        policy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
        notice: { enabled: false, title: '', body: '', images: [] },
        supportsPortalV050Controls: true,
        disabled: false,
        onSelect() {},
        onTrack() {},
        onChange() {},
        onRefresh() {},
        onBusyChange() {},
      }),
    );

  const existingHtml = renderForScope('existing_customer');
  assert.match(existingHtml, /已有客户专属/);
  assert.equal(existingHtml.includes('新客户专属'), false);
  assert.equal(existingHtml.includes('公开母链接专属'), false);

  const newHtml = renderForScope('new_customer');
  assert.match(newHtml, /新客户专属/);
  assert.equal(newHtml.includes('已有客户专属'), false);
  assert.equal(newHtml.includes('公开母链接专属'), false);

  const intakeHtml = renderForScope('public_intake');
  assert.match(intakeHtml, /公开母链接专属/);
  assert.equal(intakeHtml.includes('已有客户专属'), false);
  assert.equal(intakeHtml.includes('新客户专属'), false);
});

test('PortalPolicyPresetBar isolates cross-event profiles and blocks in-place mutation controls', () => {
  const { PortalPolicyPresetBar } = presetBarMod;
  const localProfile = makeProfile({
    profileId: '00000000-0000-4000-8000-000000000201',
    scopeKind: 'public_intake',
    name: '本场模板',
  });
  const remoteProfile = makeProfile({
    profileId: '00000000-0000-4000-8000-000000000202',
    sourceEventId: OTHER_EVENT_ID,
    sourceEventName: '冬CM107',
    scopeKind: 'public_intake',
    name: '上场招单模板',
    expiryMode: 'exact_datetime',
    defaultExpiryDays: null,
    expiryExactAt: '2026-12-30T15:00:00.000Z',
    intakeChildExpiryMode: 'follow_mother',
    intakeChildExpiryOffsetDays: -2,
    intakeShowTeamName: true,
    intakeShowEventName: false,
  });

  const html = renderToStaticMarkup(
    createElement(PortalPolicyPresetBar, {
      scope: SCOPE,
      scopeKind: 'public_intake',
      profiles: [localProfile, remoteProfile],
      selectedId: remoteProfile.profileId,
      loadedPreset: remoteProfile,
      mode: 'custom',
      accessMode: remoteProfile.accessMode,
      expiryMode: 'exact_datetime',
      expiryExactAt: remoteProfile.expiryExactAt,
      defaultExpiryDays: null,
      intakeChildExpiryMode: 'follow_mother',
      intakeChildExpiryOffsetDays: -2,
      intakeChildExpiryDays: null,
      intakeChildExpiryExactAt: null,
      intakeShowTeamName: true,
      intakeShowEventName: false,
      policy: remoteProfile.fieldPolicy,
      notice: remoteProfile.notice,
      supportsPortalV050Controls: true,
      disabled: false,
      onSelect() {},
      onTrack() {},
      onChange() {},
      onRefresh() {},
      onBusyChange() {},
    }),
  );

  assert.match(html, /团队其他活动设定档/);
  assert.match(html, /上场招单模板（冬CM107）/);
  assert.match(html, /已套用跨活动「上场招单模板」/);
  assert.match(html, /另存为本活动设定档/);
  // Remote profile MUST NOT expose in-place update, rename, or delete buttons
  assert.equal(html.includes('更新当前设定档'), false);
  assert.equal(html.includes('重命名所选设定档'), false);
  assert.equal(html.includes('删除所选设定档'), false);
});

test('CustomerPortalIntakeManager cards render v0.5.0 child expiry offsets and showTeamName/showEventName badges', () => {
  const { CustomerPortalIntakeManager } = managerMod;
  const link: CustomerPortalTypedIntakeLinkSummary = {
    intakeId: '00000000-0000-4000-8000-000000000301',
    label: '春季公开招单',
    status: 'active',
    token: null,
    tokenHint: 'abcd',
    expiresAt: '2026-12-30T14:59:00.000Z',
    revokedAt: null,
    maxClaims: 20,
    claimCount: 3,
    maxVisits: 0,
    visitCount: 5,
    activeSpawnedCount: 3,
    spawnedWithRecordedCount: 0,
    verificationMode: 'none',
    verificationQuestion: '',
    passcode: '',
    answers: [],
    accessMode: 'editable',
    childExpiryMode: 'follow_mother',
    childExpiryDays: null,
    childExpiryOffsetDays: -3,
    childExpiryExactAt: null,
    showTeamName: true,
    showEventName: false,
    allowRealtimeImportOverride: null,
    cutoffLocked: false,
    showProductQuickPresets: true,
    effectiveShowProductQuickPresets: true,
    fieldPolicyOverride: null,
    effectiveFieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    noticeOverride: null,
    effectiveNotice: null,
    chatPermissionsOverride: false,
    chatPermissions: [],
    effectiveChatPermissions: [],
    lastClaimedAt: null,
    lastVisitedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    revision: 1,
  };

  const html = renderToStaticMarkup(
    createElement(CustomerPortalIntakeManager, {
      scope: SCOPE,
      eventPriorityMode: 'five_tier',
      eventStatus: 'prepared',
      eventEndsAt: '2026-12-31T14:59:00.000Z',
      chatRooms: [],
      intakeLinks: [link],
      onCreateIntake() {},
      onEditIntake() {},
      onChanged() {},
    }),
  );

  assert.match(html, /子链接：母链接前 3 天/);
  assert.match(html, /显示团队名/);
  assert.match(html, /隐藏活动名/);
});

test('SafeMarkdown renders sanitized notice markdown safely without raw HTML injection', () => {
  const { SafeMarkdown } = safeMarkdownMod;
  const html = renderToStaticMarkup(
    createElement(SafeMarkdown, {
      content: '## 填写须知\n\n- **截单时间**：周日晚 8 点\n- [官网](https://example.com) / [恶意](javascript:alert(1))\n- <script>alert(1)</script>',
      compact: true,
      headingOffset: 2,
      className: 'cpi-notice__markdown',
    }),
  );

  assert.match(html, /<h4[^>]*>填写须知<\/h4>/);
  assert.match(html, /<strong>截单时间<\/strong>/);
  assert.match(html, /href="https:\/\/example\.com\/?"/);
  assert.equal(html.includes('javascript:alert'), false);
  assert.equal(html.includes('<script>'), false);
});

test('Portal management and public intake pages enforce v0.5.0 structural invariants', () => {
  const linksPageSource = readFileSync(new URL('../src/components/CustomerPortalLinksPage.tsx', import.meta.url), 'utf8');
  const intakePageSource = readFileSync(new URL('../src/components/CustomerPortalIntakePage.tsx', import.meta.url), 'utf8');
  const portalPageSource = readFileSync(new URL('../src/components/CustomerPortalPage.tsx', import.meta.url), 'utf8');

  // 1. Zero exposed internal sourceSystem badges or datetime-local inputs in CustomerPortalLinksPage
  assert.equal(linksPageSource.includes('portal-page__source"'), false);
  assert.equal(linksPageSource.includes('type="datetime-local"'), false);
  assert.equal(linksPageSource.includes('customer.sourceSystem ||'), false);
  assert.equal(linksPageSource.includes('[customer.sourceSystem'), false);

  // 2. FrostedDateTimePicker, ChildLinkExpiryTabs, MarkdownModeToggle, SafeMarkdown all wired
  assert.match(linksPageSource, /<FrostedDateTimePicker/);
  assert.match(linksPageSource, /<ChildLinkExpiryTabs/);
  assert.match(linksPageSource, /<MarkdownModeToggle/);
  assert.match(linksPageSource, /<SafeMarkdown/);

  // 3. NoticeEditor preserves embedded upload button inside textarea wrapper (no separate dropzone)
  assert.match(linksPageSource, /portal-page__notice-textarea-wrap[\s\S]*portal-page__notice-upload/);

  // 4. Display toggles sit directly below the notice section and above chat section in IntakeRuleEditor
  const intakeNoticeIdx = linksPageSource.indexOf('intake-notice-inherit');
  const displayTogglesIdx = linksPageSource.indexOf('portal-intake-display-toggles');
  const showTeamIdx = linksPageSource.indexOf('是否显示团队名称');
  const showEventIdx = linksPageSource.indexOf('是否显示活动名称');
  const chatAfterDisplayIdx = linksPageSource.indexOf('groupTitles.chat', displayTogglesIdx);
  assert.ok(intakeNoticeIdx > 0, 'notice section exists in IntakeRuleEditor');
  assert.ok(displayTogglesIdx > intakeNoticeIdx, 'display toggles placed after notice section');
  assert.ok(showTeamIdx > displayTogglesIdx && showEventIdx > showTeamIdx, 'both toggles present in order');
  assert.ok(chatAfterDisplayIdx > showEventIdx, 'chat section follows display toggles');

  // 5. Public intake page & customer portal dialog render notice via SafeMarkdown and honor showTeamName/showEventName
  assert.match(intakePageSource, /<SafeMarkdown/);
  assert.match(intakePageSource, /cpi-event__team/);
  assert.match(intakePageSource, /snapshot\?\.showEventName !== false/);
  assert.match(portalPageSource, /<SafeMarkdown/);
});
