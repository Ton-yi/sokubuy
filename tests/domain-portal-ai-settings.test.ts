import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  cloneCustomerPortalFieldPolicy,
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  portalEventKindLabel,
  resolveEffectivePortalAiPolicy,
  sameCustomerPortalFieldPolicy,
  summarizePortalFieldPolicy,
  type CustomerPortalAuditEvent,
  type CustomerPortalChatRoomOption,
  type CustomerPortalEventSettings,
  type CustomerPortalFieldPolicy,
  type CustomerPortalLinkSummary,
  type CustomerPortalProfile,
  type CustomerPortalTypedIntakeLinkSummary,
} from '../src/lib/customer-portal.ts';
import {
  derivePortalAiEditorState,
  selectAllPortalAiModels,
  setPortalAiAutofillEnabled,
  setPortalAiVisionAllowed,
  setPortalCatalogImageUploadAllowed,
  summarizeBoothMetadataDetails,
  summarizePortalAiPolicyTags,
  togglePortalAiModel,
} from '../src/lib/portal-ai-policy-editor.ts';
import { TWEET_AI_MODEL_LABELS, TWEET_AI_MODELS } from '../src/lib/tweet-ai-autofill.ts';
import type { TaskManagementScope } from '../src/lib/task-management.ts';

let server: ViteDevServer;
let pageMod: typeof import('../src/components/CustomerPortalLinksPage.tsx');
let managerMod: typeof import('../src/components/CustomerPortalIntakeManager.tsx');

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  pageMod = (await server.ssrLoadModule('/src/components/CustomerPortalLinksPage.tsx')) as
    typeof import('../src/components/CustomerPortalLinksPage.tsx');
  managerMod = (await server.ssrLoadModule('/src/components/CustomerPortalIntakeManager.tsx')) as
    typeof import('../src/components/CustomerPortalIntakeManager.tsx');
});

after(() => server.close());

const ROOM_MAIN: CustomerPortalChatRoomOption = {
  id: '00000000-0000-4000-8000-000000000010',
  kind: 'main',
  label: '主聊天室',
  defaultLabel: '主聊天室',
  customName: null,
  eventDay: null,
  venueId: null,
};

function sampleEventSettings(fieldPolicy: CustomerPortalFieldPolicy): CustomerPortalEventSettings {
  return {
    configured: true,
    revision: 2,
    defaultAccessMode: 'editable',
    defaultExpiryDays: 30,
    allowRealtimeImport: true,
    cutoffLocked: false,
    showProductQuickPresets: true,
    fieldPolicy,
    notice: { enabled: false, title: '', body: '', images: [], version: 0 },
    defaultChatPermissions: [],
    intakeDefaults: {
      maxClaims: 0,
      maxVisits: 0,
      verificationMode: 'none',
      verificationQuestion: '',
      passcode: '',
      answers: [],
    },
    sourceProfileId: null,
    sourceProfileName: null,
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

function sampleProfile(fieldPolicy: CustomerPortalFieldPolicy): CustomerPortalProfile {
  return {
    profileId: '00000000-0000-4000-8000-000000000099',
    name: 'AI 限制模板',
    description: '',
    isDefault: false,
    accessMode: 'editable',
    defaultExpiryDays: 14,
    allowRealtimeImport: true,
    cutoffLocked: false,
    showProductQuickPresets: true,
    fieldPolicy,
    notice: { enabled: false, title: '', body: '', images: [], version: 0 },
    defaultChatPermissions: [],
    intakeDefaults: {
      maxClaims: 20,
      maxVisits: 0,
      verificationMode: 'none',
      verificationQuestion: '',
      passcode: '',
      answers: [],
    },
    revision: 1,
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

function sampleLink(overrides: Partial<CustomerPortalLinkSummary> = {}): CustomerPortalLinkSummary {
  return {
    linkId: '00000000-0000-4000-8000-000000000041',
    customerId: '00000000-0000-4000-8000-000000000042',
    customerName: '测试客户',
    accessMode: 'editable',
    status: 'active',
    token: 'b'.repeat(64),
    tokenHint: 'bbbb',
    expiresAt: null,
    revokedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    lastAccessedAt: null,
    lastEditedAt: null,
    revision: 1,
    fieldPolicyOverride: null,
    effectiveFieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    noticeOverride: null,
    effectiveNotice: null,
    allowRealtimeImportOverride: null,
    effectiveAllowRealtimeImport: true,
    cutoffLocked: false,
    effectiveCutoffLocked: false,
    showProductQuickPresets: true,
    effectiveShowProductQuickPresets: true,
    chatPermissions: [],
    ...overrides,
  };
}

function sampleIntakeLink(
  overrides: Partial<CustomerPortalTypedIntakeLinkSummary> = {},
): CustomerPortalTypedIntakeLinkSummary {
  return {
    intakeId: '00000000-0000-4000-8000-000000000055',
    label: '公开招单',
    status: 'active',
    token: null,
    tokenHint: 'cccc',
    expiresAt: null,
    revokedAt: null,
    maxClaims: 30,
    claimCount: 3,
    maxVisits: 0,
    visitCount: 8,
    activeSpawnedCount: 3,
    spawnedWithRecordedCount: 0,
    verificationMode: 'none',
    verificationQuestion: '',
    passcode: '',
    answers: [],
    accessMode: 'editable',
    childExpiryMode: 'inherit',
    childExpiryDays: null,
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
    ...overrides,
  };
}

test('legacy policy with omitted AI/catalog fields defaults all four capabilities to enabled', () => {
  const legacy: CustomerPortalFieldPolicy = { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY };
  assert.equal(Object.hasOwn(legacy, 'aiAutofillEnabled'), false);
  assert.equal(Object.hasOwn(legacy, 'allowedAiModels'), false);
  assert.equal(Object.hasOwn(legacy, 'allowAiVision'), false);
  assert.equal(Object.hasOwn(legacy, 'allowCatalogImageUpload'), false);

  const effective = resolveEffectivePortalAiPolicy(legacy);
  assert.deepEqual(effective, {
    aiAutofillEnabled: true,
    allowedAiModels: null,
    allowAiVision: true,
    allowCatalogImageUpload: true,
  });

  const editor = derivePortalAiEditorState(legacy);
  assert.equal(editor.aiAutofillEnabled, true);
  assert.deepEqual(editor.selectedModels, [...TWEET_AI_MODELS]);
  assert.equal(editor.allModelsSelected, true);
  assert.equal(editor.noModelsSelected, false);
  assert.equal(editor.allowAiVision, true);
  assert.equal(editor.allowCatalogImageUpload, true);
  assert.equal(editor.visionControlDisabled, false);
  assert.equal(editor.inactiveBecauseAllowAddOff, false);
});

test('model chip toggles normalize all-selected to omitted undefined, allow unchecking last model to disable AI, and restore on re-select', () => {
  const base: CustomerPortalFieldPolicy = { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY };

  // Uncheck one model -> canonical 3-model subset
  const withoutKimi = togglePortalAiModel(base, 'kimi');
  assert.deepEqual(withoutKimi.allowedAiModels, ['agnes', 'gemini', 'openai']);
  assert.equal(derivePortalAiEditorState(withoutKimi).aiAutofillEnabled, true);
  assert.equal(derivePortalAiEditorState(withoutKimi).allModelsSelected, false);
  assert.equal(sameCustomerPortalFieldPolicy(base, withoutKimi), false);

  // Re-check 4th model -> normalizes allowedAiModels to omitted undefined (no dirty diff vs default)
  const backToAll = togglePortalAiModel(withoutKimi, 'kimi');
  assert.equal(backToAll.allowedAiModels, undefined);
  assert.equal(Object.hasOwn(backToAll, 'allowedAiModels'), false);
  assert.equal(sameCustomerPortalFieldPolicy(base, backToAll), true);

  // Uncheck all 4 models down to zero -> explicitly disables AI with allowedAiModels: []
  let current = base;
  current = togglePortalAiModel(current, 'agnes');
  current = togglePortalAiModel(current, 'gemini');
  current = togglePortalAiModel(current, 'openai');
  assert.deepEqual(current.allowedAiModels, ['kimi']);
  assert.equal(derivePortalAiEditorState(current).aiAutofillEnabled, true);

  const empty = togglePortalAiModel(current, 'kimi');
  assert.equal(empty.aiAutofillEnabled, false);
  assert.deepEqual(empty.allowedAiModels, []);
  const emptyState = derivePortalAiEditorState(empty);
  assert.equal(emptyState.aiAutofillEnabled, false);
  assert.equal(emptyState.noModelsSelected, true);
  assert.equal(emptyState.visionControlDisabled, true);

  // Selecting any single model from empty automatically restores aiAutofillEnabled: true
  const restoredOne = togglePortalAiModel(empty, 'gemini');
  assert.equal(restoredOne.aiAutofillEnabled, true);
  assert.deepEqual(restoredOne.allowedAiModels, ['gemini']);
  assert.equal(derivePortalAiEditorState(restoredOne).aiAutofillEnabled, true);

  // Select-all pill from partial normalizes allowedAiModels to omitted undefined
  const selectedAllFromPartial = selectAllPortalAiModels(restoredOne);
  assert.equal(Object.hasOwn(selectedAllFromPartial, 'allowedAiModels'), false);
  assert.equal(sameCustomerPortalFieldPolicy(base, selectedAllFromPartial), true);

  // Select-all pill from empty restores both all models (omitted) and aiAutofillEnabled: true
  const selectedAllFromEmpty = selectAllPortalAiModels(empty);
  assert.equal(selectedAllFromEmpty.aiAutofillEnabled, true);
  assert.equal(Object.hasOwn(selectedAllFromEmpty, 'allowedAiModels'), false);
  assert.equal(sameCustomerPortalFieldPolicy(base, selectedAllFromEmpty), true);
});

test('re-enabling AI switch automatically restores empty allowedAiModels to undefined while preserving non-empty subsets', () => {
  const base: CustomerPortalFieldPolicy = { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY };

  // From all-unchecked ([] + aiAutofillEnabled: false) -> turning switch ON restores default all-models without dirty diff
  const empty: CustomerPortalFieldPolicy = { ...base, aiAutofillEnabled: false, allowedAiModels: [] };
  const reopenedFromEmpty = setPortalAiAutofillEnabled(empty, true);
  assert.equal(reopenedFromEmpty.aiAutofillEnabled, true);
  assert.equal(reopenedFromEmpty.allowedAiModels, undefined);
  assert.equal(Object.hasOwn(reopenedFromEmpty, 'allowedAiModels'), false);
  assert.equal(sameCustomerPortalFieldPolicy(base, reopenedFromEmpty), true);

  // Inconsistent persisted payload { aiAutofillEnabled: true, allowedAiModels: [] } is treated as disabled and recovers cleanly
  const inconsistent: CustomerPortalFieldPolicy = { ...base, aiAutofillEnabled: true, allowedAiModels: [] };
  assert.equal(derivePortalAiEditorState(inconsistent).aiAutofillEnabled, false);
  const fixed = setPortalAiAutofillEnabled(inconsistent, true);
  assert.equal(Object.hasOwn(fixed, 'allowedAiModels'), false);
  assert.equal(derivePortalAiEditorState(fixed).aiAutofillEnabled, true);

  // From custom subset + master switch OFF -> turning switch ON preserves the chosen subset
  const subsetOff = setPortalAiAutofillEnabled({ ...base, allowedAiModels: ['openai', 'agnes'] }, false);
  assert.equal(subsetOff.aiAutofillEnabled, false);
  assert.deepEqual(subsetOff.allowedAiModels, ['agnes', 'openai']);
  const subsetOn = setPortalAiAutofillEnabled(subsetOff, true);
  assert.equal(subsetOn.aiAutofillEnabled, true);
  assert.deepEqual(subsetOn.allowedAiModels, ['agnes', 'openai']);

  // Off -> On from default omits allowedAiModels and stays clean vs DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY
  const defaultOff = setPortalAiAutofillEnabled(base, false);
  assert.equal(sameCustomerPortalFieldPolicy(base, defaultOff), false);
  const defaultOn = setPortalAiAutofillEnabled(defaultOff, true);
  assert.equal(sameCustomerPortalFieldPolicy(base, defaultOn), true);
});

test('vision and empty-catalog-upload switches operate with proper independence and clean diff semantics', () => {
  const base: CustomerPortalFieldPolicy = { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY };

  const noVision = setPortalAiVisionAllowed(base, false);
  assert.equal(noVision.allowAiVision, false);
  assert.equal(sameCustomerPortalFieldPolicy(base, noVision), false);
  assert.equal(sameCustomerPortalFieldPolicy(base, setPortalAiVisionAllowed(noVision, true)), true);

  // Catalog image upload is independent from AI autofill
  const aiOff = setPortalAiAutofillEnabled(base, false);
  assert.equal(derivePortalAiEditorState(aiOff).allowCatalogImageUpload, true);
  const aiOffAndNoCatalog = setPortalCatalogImageUploadAllowed(aiOff, false);
  assert.equal(aiOffAndNoCatalog.aiAutofillEnabled, false);
  assert.equal(aiOffAndNoCatalog.allowCatalogImageUpload, false);

  const noCatalogOnly = setPortalCatalogImageUploadAllowed(base, false);
  assert.equal(derivePortalAiEditorState(noCatalogOnly).aiAutofillEnabled, true);
  assert.equal(derivePortalAiEditorState(noCatalogOnly).allowCatalogImageUpload, false);
  assert.equal(sameCustomerPortalFieldPolicy(base, noCatalogOnly), false);
  assert.equal(sameCustomerPortalFieldPolicy(base, setPortalCatalogImageUploadAllowed(noCatalogOnly, true)), true);
});

test('sameCustomerPortalFieldPolicy and summarizePortalFieldPolicy reflect all AI and catalog policy combinations', () => {
  const base: CustomerPortalFieldPolicy = { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY };

  // Default policy summary does not emit redundant AI/catalog text
  const defaultSummary = summarizePortalFieldPolicy(base, 'three_tier');
  assert.equal(defaultSummary.includes('AI'), false);
  assert.equal(defaultSummary.includes('品书图'), false);

  // Restricted subset + text-only + no catalog upload
  const restricted: CustomerPortalFieldPolicy = {
    ...base,
    aiAutofillEnabled: true,
    allowedAiModels: ['kimi', 'agnes'],
    allowAiVision: false,
    allowCatalogImageUpload: false,
  };
  const restrictedSummary = summarizePortalFieldPolicy(restricted, 'three_tier');
  assert.match(restrictedSummary, /AI 模型：Agnes AI／Kimi Vision/);
  assert.match(restrictedSummary, /AI 仅文字/);
  assert.match(restrictedSummary, /禁止补空品书图/);

  // Order-insensitive comparison on allowedAiModels
  assert.equal(
    sameCustomerPortalFieldPolicy(restricted, { ...restricted, allowedAiModels: ['agnes', 'kimi'] }),
    true,
  );
  // Explicit 4-element array differs from undefined in sameCustomerPortalFieldPolicy (reason why editor normalizes to omitted)
  assert.equal(
    sameCustomerPortalFieldPolicy(base, { ...base, allowedAiModels: [...TWEET_AI_MODELS] }),
    false,
  );

  // Disabled AI via flag or empty model list both summarize as 关闭 AI 填单
  assert.match(summarizePortalFieldPolicy({ ...base, aiAutofillEnabled: false }), /关闭 AI 填单/);
  assert.match(summarizePortalFieldPolicy({ ...base, allowedAiModels: [] }), /关闭 AI 填单/);
  assert.equal(summarizePortalFieldPolicy({ ...base, aiAutofillEnabled: false, allowAiVision: false }).includes('AI 仅文字'), false);
});

test('policyForSubmit and intake/profile form helpers preserve all AI and catalog fields across all four surfaces', () => {
  const {
    policyForSubmit,
    initialIntakeFormRules,
    applyProfileToIntakeFormRules,
    buildIntakeSubmitPayload,
  } = pageMod;

  const customPolicy: CustomerPortalFieldPolicy = {
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    allowedPriorities: ['high', 'normal'],
    aiAutofillEnabled: true,
    allowedAiModels: ['openai', 'agnes'],
    allowAiVision: false,
    allowCatalogImageUpload: false,
  };

  // Both modern and pre-priority servers retain all AI/catalog fields cleanly
  const modernSubmit = policyForSubmit(customPolicy, true);
  assert.deepEqual(modernSubmit.allowedPriorities, ['high', 'normal']);
  assert.deepEqual(modernSubmit.allowedAiModels, ['agnes', 'openai']);
  assert.equal(modernSubmit.aiAutofillEnabled, true);
  assert.equal(modernSubmit.allowAiVision, false);
  assert.equal(modernSubmit.allowCatalogImageUpload, false);

  const legacyPrioritySubmit = policyForSubmit(customPolicy, false);
  assert.equal(Object.hasOwn(legacyPrioritySubmit, 'allowedPriorities'), false);
  assert.deepEqual(legacyPrioritySubmit.allowedAiModels, ['agnes', 'openai']);
  assert.equal(legacyPrioritySubmit.allowAiVision, false);
  assert.equal(legacyPrioritySubmit.allowCatalogImageUpload, false);

  // Omitted optional keys stay absent (never own-property undefined that would fail decodeFieldPolicy)
  const restored = setPortalAiAutofillEnabled({ ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, aiAutofillEnabled: false, allowedAiModels: [] }, true);
  const submittedRestored = policyForSubmit(restored, true);
  assert.equal(Object.hasOwn(submittedRestored, 'allowedAiModels'), false);
  assert.equal(sameCustomerPortalFieldPolicy(submittedRestored, DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY), true);

  // Public intake create -> profile apply -> submit round-trip preserves AI/catalog fields
  const ctx = {
    eventSettings: sampleEventSettings(cloneCustomerPortalFieldPolicy(customPolicy)),
    chatRooms: [ROOM_MAIN],
    supportsStage8fControls: true,
    supportsPriorityControls: true,
  };
  const created = initialIntakeFormRules(ctx);
  assert.equal(sameCustomerPortalFieldPolicy(created.policy, customPolicy), true);

  const profilePolicy: CustomerPortalFieldPolicy = {
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    aiAutofillEnabled: false,
    allowedAiModels: [],
    allowCatalogImageUpload: false,
  };
  const applied = applyProfileToIntakeFormRules(created, sampleProfile(profilePolicy), [ROOM_MAIN]);
  assert.equal(applied.policyMode, 'custom');
  assert.equal(applied.policy.aiAutofillEnabled, false);
  assert.deepEqual(applied.policy.allowedAiModels, []);
  assert.equal(applied.policy.allowCatalogImageUpload, false);

  const built = buildIntakeSubmitPayload(applied, ctx, Date.parse('2026-12-10T00:00:00.000Z'));
  assert.equal(built.ok, true);
  if (built.ok) {
    assert.equal(built.payload.fieldPolicyOverride?.aiAutofillEnabled, false);
    assert.deepEqual(built.payload.fieldPolicyOverride?.allowedAiModels, []);
    assert.equal(built.payload.fieldPolicyOverride?.allowCatalogImageUpload, false);
  }
});

test('audit event label and summary clearly describe booth_metadata_filled and embedded boothMetadata', () => {
  const { eventDetailSummary } = pageMod;
  assert.equal(portalEventKindLabel('booth_metadata_filled'), '客户补全摊位资料');

  const standaloneEvent: CustomerPortalAuditEvent = {
    id: '00000000-0000-4000-8000-000000000071',
    linkId: '00000000-0000-4000-8000-000000000041',
    customerId: '00000000-0000-4000-8000-000000000042',
    customerName: 'Alice',
    eventKind: 'booth_metadata_filled',
    actorKind: 'customer_portal',
    actorName: '客户自主维护（Alice）',
    details: { boothNameFilled: true, boothInfoUrlFilled: true, catalogImagesFilled: true, catalogImageCount: 2 },
    occurredAt: '2026-12-01T12:00:00.000Z',
  };
  assert.equal(eventDetailSummary(standaloneEvent), '补全 社团名、摊位链接、品书图 2 张');

  const demandAddedWithFill: CustomerPortalAuditEvent = {
    ...standaloneEvent,
    eventKind: 'demand_added',
    details: { taskIds: ['t1', 't2'], boothMetadata: { boothNameFilled: true, catalogImageCount: 1 } },
  };
  assert.equal(eventDetailSummary(demandAddedWithFill), '2 项 · 补全 社团名、品书图 1 张');

  assert.equal(summarizeBoothMetadataDetails({ boothNameFilled: false, catalogImageCount: 0 }, 'booth_metadata_filled'), null);
});

test('FieldPolicyEditor, LinkOverrideBadges, and CustomerPortalIntakeManager render AI/catalog controls, warnings, and summaries accurately', () => {
  const { FieldPolicyEditor, LinkOverrideBadges } = pageMod;
  const { CustomerPortalIntakeManager } = managerMod;

  // 1. Default policy: all 4 chips pressed, no "全选" pill, no empty warning, vision enabled
  const defaultHtml = renderToStaticMarkup(
    createElement(FieldPolicyEditor, {
      value: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      onChange() {},
      accessMode: 'editable',
      idPrefix: 'test-default',
      eventPriorityMode: 'three_tier',
    }),
  );
  assert.match(defaultHtml, /AI 识别填单与品书图补录/);
  assert.match(defaultHtml, /允许客户使用 AI 识别填单/);
  assert.match(defaultHtml, /允许连同品书图视觉识别/);
  assert.match(defaultHtml, /允许客户补空品书图/);
  for (const modelId of TWEET_AI_MODELS) {
    assert.ok(defaultHtml.includes(TWEET_AI_MODEL_LABELS[modelId]), modelId);
  }
  assert.equal(defaultHtml.includes('>全选<'), false);
  assert.equal(defaultHtml.includes('未选择任何模型，等同关闭此链接的 AI 填单'), false);
  assert.equal(defaultHtml.includes('当前已关闭「允许客户新增需求」'), false);

  // 2. Empty model list + allowAdd=false + compact mode: shows warning, "全选" pill, allowAdd note, dimmed vision, independent catalog upload
  const emptyRestrictedHtml = renderToStaticMarkup(
    createElement(FieldPolicyEditor, {
      value: {
        ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
        allowAdd: false,
        aiAutofillEnabled: false,
        allowedAiModels: [],
        allowCatalogImageUpload: true,
      },
      onChange() {},
      accessMode: 'editable',
      idPrefix: 'test-empty',
      compact: true,
      eventPriorityMode: 'five_tier',
    }),
  );
  assert.match(emptyRestrictedHtml, /data-compact="true"/);
  assert.match(emptyRestrictedHtml, /当前已关闭「允许客户新增需求」/);
  assert.match(emptyRestrictedHtml, /未选择任何模型，等同关闭此链接的 AI 填单/);
  assert.match(emptyRestrictedHtml, />全选</);
  assert.match(emptyRestrictedHtml, /data-disabled-soft="true"/);
  assert.match(emptyRestrictedHtml, /id="test-empty-ai-vision"[^>]*disabled=""/);
  assert.equal(/id="test-empty-catalog-upload"[^>]*disabled=""/.test(emptyRestrictedHtml), false);

  // 3. LinkOverrideBadges: default custom override has no extra AI badge; restricted override shows concise AI/catalog badges
  const defaultOverrideHtml = renderToStaticMarkup(
    createElement(LinkOverrideBadges, {
      link: sampleLink({
        fieldPolicyOverride: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, note: 'required' },
        effectiveFieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, note: 'required' },
      }),
      chatRooms: [],
      supportsStage8fControls: true,
      eventPriorityMode: 'three_tier',
    }),
  );
  assert.match(defaultOverrideHtml, /自定义字段/);
  assert.equal(defaultOverrideHtml.includes('关闭 AI 填单'), false);

  const restrictedOverridePolicy: CustomerPortalFieldPolicy = {
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    allowedAiModels: ['gemini'],
    allowAiVision: false,
    allowCatalogImageUpload: false,
  };
  const restrictedOverrideHtml = renderToStaticMarkup(
    createElement(LinkOverrideBadges, {
      link: sampleLink({
        fieldPolicyOverride: restrictedOverridePolicy,
        effectiveFieldPolicy: restrictedOverridePolicy,
      }),
      chatRooms: [],
      supportsStage8fControls: true,
      eventPriorityMode: 'three_tier',
    }),
  );
  assert.match(restrictedOverrideHtml, /自定义字段/);
  assert.match(restrictedOverrideHtml, /AI 模型：Gemini Flash/);
  assert.match(restrictedOverrideHtml, /AI 仅文字/);
  assert.match(restrictedOverrideHtml, /禁止补空品书图/);

  // 4. CustomerPortalIntakeManager cards reflect AI/catalog policy chips and tooltip
  assert.deepEqual(
    summarizePortalAiPolicyTags(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, { accessMode: 'read_only' }),
    [],
  );
  assert.deepEqual(
    summarizePortalAiPolicyTags({ ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowAdd: false }, { accessMode: 'editable' }),
    [],
  );

  const intakeHtml = renderToStaticMarkup(
    createElement(CustomerPortalIntakeManager, {
      scope: {
        client: {} as TaskManagementScope['client'],
        teamId: '00000000-0000-4000-8000-000000000001',
        eventId: '00000000-0000-4000-8000-000000000002',
        userId: '00000000-0000-4000-8000-000000000003',
      },
      eventPriorityMode: 'five_tier',
      eventStatus: 'prepared',
      eventEndsAt: null,
      chatRooms: [ROOM_MAIN],
      intakeLinks: [
        sampleIntakeLink({
          intakeId: '00000000-0000-4000-8000-000000000051',
          label: '默认招单',
          effectiveFieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
        }),
        sampleIntakeLink({
          intakeId: '00000000-0000-4000-8000-000000000052',
          label: '受限招单',
          fieldPolicyOverride: restrictedOverridePolicy,
          effectiveFieldPolicy: restrictedOverridePolicy,
        }),
      ],
      onCreateIntake() {},
      onEditIntake() {},
      onChanged() {},
    }),
  );
  assert.match(intakeHtml, /AI 填单已开启/);
  assert.match(intakeHtml, /可补空品书图/);
  assert.match(intakeHtml, /AI 模型：Gemini Flash/);
  assert.match(intakeHtml, /AI 仅文字/);
  assert.match(intakeHtml, /禁止补空品书图/);
});
