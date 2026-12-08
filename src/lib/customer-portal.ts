import { isConflictCode } from './conflict-code.ts';
import { uploadManagedMedia, discardManagedDraftMedia } from './media-storage.ts';
import { decodeEventPriorityMode, isDemandPriority, normalizeAllowedPriorities, resolveEffectivePortalPriorities, type EventPriorityMode } from '../domain/priority.ts';
import { summarizePortalPriority } from './customer-portal-settings.ts';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { NumberingRule } from '../domain/types.ts';
import { normalizeBoothInfoUrl } from './booth-info-url.ts';
import type { BoothExistingProductSource } from './booth-product-catalog.ts';
import { prepareUploadImage, prepareUploadImageDetailed } from './upload-image.ts';
import { operationId } from './id.ts';
import { parseCloudConfig } from './cloud-config.ts';
import type { CloudDemandTask, DemandPriority, FieldDemandImage } from './cloud-demand.ts';
import { withFieldRequestDeadline, type FieldTaskState } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { TaskEntryBooth, TaskEntryCatalog, TaskEntryHall, TaskEntryJoinedBooth } from './task-entry.ts';
import type { ManagedTask, TaskManagementScope } from './task-management.ts';
import {
  isTweetAiModelId,
  normalizeAllowedAiModels,
  TWEET_AI_MODEL_LABELS,
  TWEET_AI_MODELS,
  type TweetAiModelId,
} from './tweet-ai-autofill.ts';
import {
  decodeProductQuickPresetsList,
  type ProductQuickPreset,
} from './team-product-quick-presets.ts';
import {
  decodeCustomerIdentity,
  decodeIntakeDefaults,
  decodeRecoveryPinStatus,
  DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS,
  isCustomerPortalIntakeChildExpiryMode,
  sameCustomerPortalIntakeDefaults,
  validateIntakeDefaultsInput,
  type CustomerPortalCustomerIdentity,
  type CustomerPortalIntakeChildExpiryMode,
  type CustomerPortalIntakeDefaults,
  type CustomerPortalIntakeLinkSummary,
  type CustomerPortalIntakeStatus,
  type CustomerPortalIntakeVerificationMode,
  type CustomerPortalRecoveryPinStatus,
} from './customer-portal-intake-model.ts';

export type CustomerPortalEventStatus = 'draft' | 'prepared' | 'active' | 'settling' | 'closed' | 'archived';
export type CustomerPortalAccessMode = 'read_only' | 'editable';
export type CustomerPortalLinkStatus = 'active' | 'expired' | 'revoked';
export type CustomerPortalSourceType = 'manual' | 'portal' | 'external_hub';
export type CustomerPortalChatPermission = 'none' | 'read' | 'write';
export type CustomerPortalChatRoomKind = 'main' | 'day' | 'venue';
export type CustomerPortalChatRoomOption = {
  id: string;
  kind: CustomerPortalChatRoomKind;
  eventDay: string | null;
  venueId: string | null;
  label: string;
  defaultLabel: string;
  customName: string | null;
};
export type CustomerPortalChatPermissionGrant = {
  roomId: string;
  permission: 'read' | 'write';
};
export type CustomerPortalAuthorizedChatRoom = {
  roomId: string;
  kind: CustomerPortalChatRoomKind;
  eventDay: string | null;
  venueId: string | null;
  label: string;
  permission: 'read' | 'write';
  canSend: boolean;
};
export type CustomerPortalChatMessage = {
  id: string;
  roomId: string;
  sequence: string;
  authorKind: 'member' | 'customer_portal';
  authorName: string;
  isOwn: boolean;
  kind: 'message' | 'rescue';
  body: string;
  imageCount: number;
  images?: string[];
  createdAt: string;
};
export type CustomerPortalLockReason =
  | 'event_closed'
  | 'event_finalized'
  | 'cutoff_locked'
  | 'realtime_import_disabled'
  | 'day_frozen'
  | 'task_done'
  | 'purchase_recorded'
  | 'provisional_marked'
  | 'pending_allocation'
  | 'settlement_transfer_locked';

export type CustomerPortalFieldMode = 'hidden' | 'optional' | 'required';
export type CustomerPortalConfigurableFieldKey = 'referenceUnitPriceMinor' | 'maxUnitPriceMinor' | 'priority' | 'note';
export type CustomerPortalFieldPolicy = {
  allowAdd: boolean;
  allowRemove: boolean;
  referenceUnitPriceMinor: CustomerPortalFieldMode;
  maxUnitPriceMinor: CustomerPortalFieldMode;
  priority: CustomerPortalFieldMode;
  allowedPriorities?: DemandPriority[];
  note: CustomerPortalFieldMode;
  aiAutofillEnabled?: boolean;
  allowedAiModels?: TweetAiModelId[];
  allowAiVision?: boolean;
  allowCatalogImageUpload?: boolean;
};
export type EffectivePortalAiPolicy = {
  aiAutofillEnabled: boolean;
  allowedAiModels: TweetAiModelId[] | null;
  allowAiVision: boolean;
  allowCatalogImageUpload: boolean;
};
export type CustomerPortalNoticeInput = { enabled: boolean; title: string; body: string; images?: readonly string[] };
export type CustomerPortalNoticeConfig = CustomerPortalNoticeInput & { version: number; images: string[] };
export type CustomerPortalActiveNotice = { title: string; body: string; images: string[]; version: number; contentHash: string };
export type CustomerPortalEventSettings = {
  configured: boolean;
  revision: number;
  defaultAccessMode: CustomerPortalAccessMode;
  defaultExpiryDays: number | null;
  allowRealtimeImport: boolean;
  cutoffLocked: boolean;
  showProductQuickPresets: boolean;
  fieldPolicy: CustomerPortalFieldPolicy;
  notice: CustomerPortalNoticeConfig;
  defaultChatPermissions?: CustomerPortalChatPermissionGrant[];
  intakeDefaults?: CustomerPortalIntakeDefaults;
  sourceProfileId: string | null;
  sourceProfileName: string | null;
  updatedAt: string | null;
};
export type CustomerPortalProfileScopeKind = 'existing_customer' | 'new_customer' | 'public_intake';
export type CustomerPortalProfileExpiryMode = 'days' | 'never' | 'exact_datetime' | 'until_event_end';

export function isCustomerPortalProfileScopeKind(value: unknown): value is CustomerPortalProfileScopeKind {
  return value === 'existing_customer' || value === 'new_customer' || value === 'public_intake';
}

export function isCustomerPortalProfileExpiryMode(value: unknown): value is CustomerPortalProfileExpiryMode {
  return value === 'days' || value === 'never' || value === 'exact_datetime' || value === 'until_event_end';
}

export type CustomerPortalProfile = {
  profileId: string;
  sourceEventId?: string;
  sourceEventName?: string;
  scopeKind?: CustomerPortalProfileScopeKind;
  name: string;
  description: string;
  isDefault: boolean;
  accessMode: CustomerPortalAccessMode;
  defaultExpiryDays: number | null;
  expiryMode?: CustomerPortalProfileExpiryMode;
  expiryExactAt?: string | null;
  intakeChildExpiryMode?: CustomerPortalIntakeChildExpiryMode;
  intakeChildExpiryOffsetDays?: number;
  intakeChildExpiryDays?: number | null;
  intakeChildExpiryExactAt?: string | null;
  intakeShowTeamName?: boolean;
  intakeShowEventName?: boolean;
  allowRealtimeImport: boolean;
  cutoffLocked: boolean;
  showProductQuickPresets: boolean;
  fieldPolicy: CustomerPortalFieldPolicy;
  notice: CustomerPortalNoticeConfig;
  defaultChatPermissions?: CustomerPortalChatPermissionGrant[];
  intakeDefaults?: CustomerPortalIntakeDefaults;
  revision: number;
  updatedAt: string;
};
export type CustomerPortalOverrideMode = 'keep' | 'inherit' | 'custom';
export type CustomerPortalUpdateEventSettingsInput = {
  expectedRevision: number;
  defaultAccessMode: CustomerPortalAccessMode;
  defaultExpiryDays: number | null;
  allowRealtimeImport?: boolean;
  cutoffLocked?: boolean;
  showProductQuickPresets?: boolean;
  fieldPolicy: CustomerPortalFieldPolicy;
  notice: CustomerPortalNoticeInput;
  defaultChatPermissions?: readonly { roomId: string; permission: CustomerPortalChatPermission }[];
  intakeDefaults?: CustomerPortalIntakeDefaults;
  sourceProfileId?: string | null;
};
export type CustomerPortalSaveProfileInput = {
  profileId?: string | null;
  expectedRevision?: number | null;
  scopeKind?: CustomerPortalProfileScopeKind;
  name: string;
  description?: string;
  isDefault?: boolean;
  accessMode?: CustomerPortalAccessMode;
  defaultExpiryDays?: number | null;
  expiryMode?: CustomerPortalProfileExpiryMode;
  expiryExactAt?: string | null;
  intakeChildExpiryMode?: CustomerPortalIntakeChildExpiryMode;
  intakeChildExpiryOffsetDays?: number;
  intakeChildExpiryDays?: number | null;
  intakeChildExpiryExactAt?: string | null;
  intakeShowTeamName?: boolean;
  intakeShowEventName?: boolean;
  allowRealtimeImport?: boolean;
  cutoffLocked?: boolean;
  showProductQuickPresets?: boolean;
  fieldPolicy: CustomerPortalFieldPolicy;
  notice: CustomerPortalNoticeInput;
  defaultChatPermissions?: readonly { roomId: string; permission: CustomerPortalChatPermission }[];
  intakeDefaults?: CustomerPortalIntakeDefaults;
};
export type CustomerPortalDeleteProfileInput = { profileId: string; expectedRevision: number };

export const DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY: CustomerPortalFieldPolicy = Object.freeze({
  allowAdd: true, allowRemove: true, referenceUnitPriceMinor: 'optional', maxUnitPriceMinor: 'optional',
  priority: 'optional', note: 'optional',
});

export function cloneCustomerPortalFieldPolicy(
  policy: CustomerPortalFieldPolicy | null | undefined,
): CustomerPortalFieldPolicy {
  const source = policy ?? DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY;
  return {
    allowAdd: source.allowAdd,
    allowRemove: source.allowRemove,
    referenceUnitPriceMinor: source.referenceUnitPriceMinor,
    maxUnitPriceMinor: source.maxUnitPriceMinor,
    priority: source.priority,
    note: source.note,
    ...(source.allowedPriorities !== undefined
      ? { allowedPriorities: normalizeAllowedPriorities(source.allowedPriorities) }
      : {}),
    ...(source.aiAutofillEnabled !== undefined ? { aiAutofillEnabled: source.aiAutofillEnabled } : {}),
    ...(source.allowedAiModels !== undefined
      ? { allowedAiModels: normalizeAllowedAiModels(source.allowedAiModels) }
      : {}),
    ...(source.allowAiVision !== undefined ? { allowAiVision: source.allowAiVision } : {}),
    ...(source.allowCatalogImageUpload !== undefined
      ? { allowCatalogImageUpload: source.allowCatalogImageUpload }
      : {}),
  };
}

export function resolveEffectivePortalAiPolicy(policy: CustomerPortalFieldPolicy | null | undefined): EffectivePortalAiPolicy {
  const allowedAiModels = policy?.allowedAiModels === undefined
    ? null
    : normalizeAllowedAiModels(policy.allowedAiModels);
  const aiAutofillEnabled = (policy?.aiAutofillEnabled ?? true)
    && (allowedAiModels === null || allowedAiModels.length > 0);
  return {
    aiAutofillEnabled,
    allowedAiModels,
    allowAiVision: policy?.allowAiVision ?? true,
    allowCatalogImageUpload: policy?.allowCatalogImageUpload ?? true,
  };
}

export const CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET = 'stallrun-portal-notice-images';
export const CUSTOMER_PORTAL_MAX_NOTICE_IMAGES = 6;
export const CUSTOMER_PORTAL_NOTICE_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET = 'stallrun-demand-images';
export const CUSTOMER_PORTAL_MAX_DEMAND_IMAGES = 6;
export const CUSTOMER_PORTAL_MAX_CATALOG_IMAGES = 4;
export const CUSTOMER_PORTAL_DEMAND_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION = 'customer-portal-demand-images';
export const CUSTOMER_PORTAL_DEMAND_IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif';

export const CUSTOMER_PORTAL_CHAT_IMAGE_BUCKET = 'stallrun-field-chat';
export const CUSTOMER_PORTAL_MAX_CHAT_IMAGES = 3;
export const CUSTOMER_PORTAL_CHAT_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const CUSTOMER_PORTAL_CHAT_IMAGE_FUNCTION = 'customer-portal-chat-images';
export const CUSTOMER_PORTAL_CHAT_IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif';

export type CustomerPortalDemandImageUploadScope =
  | { mode: 'add'; boothId?: string }
  | { mode: 'edit'; taskId: string }
  | { mode: 'catalog'; boothId: string; joinedBoothId?: string };
export type CustomerPortalDemandImageUploadResult = {
  path: string; url: string; mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'; size: number; expiresAt: string;
};
export type CustomerPortalSignedDemandImagesResult = { urls: Record<string, string>; expiresAt: string };
export type CustomerPortalChatImageUploadResult = {
  hd?: boolean;
  path: string; url: string; mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'; size: number; expiresAt: string;
};
export type CustomerPortalSignedChatImagesResult = { urls: Record<string, string>; expiresAt: string };

export const CUSTOMER_PORTAL_NOTICE_ACK_PREFIX = 'sokubuy.portal-notice-ack.v1:';

export type CustomerPortalTypedIntakeLinkSummary = CustomerPortalIntakeLinkSummary<
  CustomerPortalFieldPolicy,
  CustomerPortalNoticeConfig,
  CustomerPortalActiveNotice,
  CustomerPortalChatPermissionGrant
>;

export type CustomerPortalLinkSummary = {
  fieldPolicyOverride: CustomerPortalFieldPolicy | null;
  effectiveFieldPolicy: CustomerPortalFieldPolicy;
  noticeOverride: CustomerPortalNoticeConfig | null;
  effectiveNotice: CustomerPortalActiveNotice | null;
  allowRealtimeImportOverride: boolean | null;
  effectiveAllowRealtimeImport: boolean;
  cutoffLocked: boolean;
  effectiveCutoffLocked: boolean;
  showProductQuickPresets: boolean;
  effectiveShowProductQuickPresets: boolean;
  chatPermissionsOverride?: boolean;
  chatPermissions: CustomerPortalChatPermissionGrant[];
  sourceIntakeId?: string | null;
  sourceIntakeLabel?: string | null;
  hasRecoveryPin?: boolean;
  recoveryPinLocked?: boolean;
  customerIdentity?: CustomerPortalCustomerIdentity | null;
  linkId: string;
  customerId: string;
  customerName: string;
  accessMode: CustomerPortalAccessMode;
  status: CustomerPortalLinkStatus;
  token: string | null;
  tokenHint: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastAccessedAt: string | null;
  lastEditedAt: string | null;
  revision: number;
};

export type CustomerPortalCustomerRow = {
  customerId: string;
  customerName: string;
  customerIdentity?: CustomerPortalCustomerIdentity | null;
  sourceSystem: string;
  taskCount: number;
  recordedCount: number;
  activeLink: CustomerPortalLinkSummary | null;
};

export type CustomerPortalAuditEvent = {
  id: string;
  linkId: string | null;
  customerId: string;
  customerName: string;
  eventKind:
    | 'link_created'
    | 'link_rotated'
    | 'link_updated'
    | 'link_revoked'
    | 'portal_accessed'
    | 'demand_added'
    | 'demand_edited'
    | 'demand_removed'
    | 'chat_permissions_updated'
    | 'chat_message_sent'
    | 'intake_claimed'
    | 'intake_pin_set'
    | 'intake_pin_cleared'
    | 'intake_pin_recovered'
    | 'customer_identity_updated'
    | 'booth_metadata_filled';
  actorKind: 'manager' | 'customer_portal';
  actorName: string;
  details: Record<string, unknown>;
  occurredAt: string;
};

export type CustomerPortalLinksResponse = {
  eventPriorityMode: EventPriorityMode;
  supportsPriorityControls: boolean;
  supportsPublicIntake?: boolean;
  supportsIntakeUntilEventEnd?: boolean;
  supportsPortalV050Controls?: boolean;
  teamName?: string;
  eventStartsAt?: string | null;
  eventEndsAt?: string | null;
  eventDays?: string[];
  isTeamMember: boolean;
  supportsStage8fControls: boolean;
  supportsStage8mControls?: boolean;
  supportsProductQuickPresets?: boolean;
  eventSettings: CustomerPortalEventSettings;
  profiles: CustomerPortalProfile[];
  teamProfiles?: CustomerPortalProfile[];
  chatRooms: CustomerPortalChatRoomOption[];
  intakeLinks?: CustomerPortalTypedIntakeLinkSummary[];
  eventId: string;
  eventName: string;
  eventStatus: CustomerPortalEventStatus;
  customers: CustomerPortalCustomerRow[];
  links: CustomerPortalLinkSummary[];
  recentEvents: CustomerPortalAuditEvent[];
};

export type CustomerPortalInfo = {
  priorityMode: EventPriorityMode;
  supportsBoothPriority: boolean;
  allowedPriorities: DemandPriority[];
  chatImagesSupported?: boolean;
  fieldPolicy: CustomerPortalFieldPolicy;
  notice: CustomerPortalActiveNotice | null;
  allowRealtimeImport: boolean;
  cutoffLocked: boolean;
  showProductQuickPresets: boolean;
  productQuickPresets: ProductQuickPreset[];
  writeLockReason: CustomerPortalLockReason | null;
  hasValidCustomerName: boolean;
  chatRooms: CustomerPortalAuthorizedChatRoom[];
  identity?: CustomerPortalCustomerIdentity | null;
  recoveryPin?: CustomerPortalRecoveryPinStatus | null;
  linkId: string;
  showEventName?: boolean;
  eventName: string;
  eventStatus: CustomerPortalEventStatus;
  eventClosed: boolean;
  eventFinalized: boolean;
  customerName: string;
  accessMode: CustomerPortalAccessMode;
  effectiveCanEdit: boolean;
  expiresAt: string | null;
  tokenHint: string;
  revision: string;
  days: string[];
  frozenDays: (string | null)[];
};

export type CustomerPortalExternalImage = {
  url: string;
  source: 'request' | 'booth';
};

export type CustomerPortalPurchase = {
  quantity: number;
  unitPriceMinor: number | null;
  amountMinor: number | null;
  resultStatus: 'purchased' | 'partial' | 'unavailable' | 'cancelled';
  recordedAt: string;
};

export type CustomerPortalTask = {
  taskId: string;
  taskVersion: string;
  requestId: string;
  sourceType?: CustomerPortalSourceType;
  externalOrderId?: string | null;
  externalItemId?: string | null;
  eventBoothId: string;
  eventMapId: string;
  boothIsMapped: boolean;
  eventDay: string | null;
  venueName: string;
  hallName: string;
  boothCode: string;
  joinedBoothIds?: [string, string];
  joinedBoothCodes?: [string, string];
  boothName: string | null;
  boothInfoUrl: string | null;
  itemName: string;
  quantityRequested: number;
  unitLabel: string;
  referenceUnitPriceMinor: number | null;
  maxUnitPriceMinor: number | null;
  priority: DemandPriority;
  note: string | null;
  demandImages: string[];
  externalImages: CustomerPortalExternalImage[];
  executionStatus: 'assigned' | 'en_route' | 'queuing' | 'buying' | 'done';
  resultStatus: 'not_recorded' | 'purchased' | 'partial' | 'unavailable' | 'cancelled';
  provisional: 'partial' | 'unavailable' | null;
  purchase: CustomerPortalPurchase | null;
  pendingAllocation: boolean;
  settlementFrozen: boolean;
  settlementLocationLocked: boolean;
  locked: boolean;
  priorityLocked: boolean;
  lockReason: CustomerPortalLockReason | null;
};

export type CustomerPortalCatalogJoinedBooth = {
  id: string;
  code: string;
  boothIds: [string, string];
  boothCodes: [string, string];
  hasTasks: boolean;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  hasCatalogImages?: boolean;
  existingProducts?: BoothExistingProductSource[];
};

export type CustomerPortalCatalogBooth = {
  id: string;
  code: string;
  prefix: string;
  number: number;
  suffix: string;
  cellId?: string;
  hasIndependentTasks?: boolean;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  hasCatalogImages?: boolean;
  existingProducts?: BoothExistingProductSource[];
  joinedBooth?: CustomerPortalCatalogJoinedBooth;
};

export type CustomerPortalCatalogHall = {
  id: string;
  day: string | null;
  name: string;
  venueName: string;
  mapId: string | null;
  numbering?: NumberingRule;
  canAdd: boolean;
  booths: CustomerPortalCatalogBooth[];
};

export type CustomerPortalCatalog = {
  days: (string | null)[];
  canAdd: boolean;
  halls: CustomerPortalCatalogHall[];
};

export type CustomerPortalSnapshot = {
  portal: CustomerPortalInfo;
  tasks: CustomerPortalTask[];
  catalog: CustomerPortalCatalog | null;
};

export type CustomerPortalAddItemDraft = {
  images?: readonly string[];
  taskId?: string;
  name: string;
  quantity: number;
  referenceUnitPriceMinor?: number | null;
  maxUnitPriceMinor?: number | null;
};

export type CustomerPortalAddDraft = {
  boothId: string;
  joinedBoothId?: string;
  priority?: DemandPriority;
  note?: string | null;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  catalogImages?: readonly string[];
  items: readonly CustomerPortalAddItemDraft[];
};

export type CustomerPortalBoothFillInput = {
  boothId: string;
  joinedBoothId?: string;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  catalogImages?: readonly string[];
};

export type CustomerPortalBoothFillResult = {
  boothId: string;
  joinedBoothId: string | null;
  boothNameFilled: boolean;
  boothInfoUrlFilled: boolean;
  catalogImagesFilled: boolean;
  catalogImageCount: number;
  revision: string;
};

export type CustomerPortalEditPatch = {
  demandImages?: readonly string[];
  taskId: string;
  expectedVersion: string;
  itemName?: string;
  quantityRequested?: number;
  referenceUnitPriceMinor?: number | null;
  maxUnitPriceMinor?: number | null;
  priority?: DemandPriority;
  note?: string | null;
};

export type CustomerPortalCreateLinkInput = {
  policyMode?: CustomerPortalOverrideMode | null;
  noticeMode?: CustomerPortalOverrideMode | null;
  fieldPolicyOverride?: CustomerPortalFieldPolicy | null;
  noticeOverride?: CustomerPortalNoticeInput | null;
  realtimeMode?: CustomerPortalOverrideMode;
  allowRealtimeImportOverride?: boolean | null;
  cutoffLocked?: boolean | null;
  showProductQuickPresets?: boolean | null;
  chatPermissionsMode?: CustomerPortalOverrideMode;
  chatPermissions?: readonly { roomId: string; permission: CustomerPortalChatPermission }[];
  customerId?: string | null;
  customerName?: string | null;
  accessMode: CustomerPortalAccessMode;
  expiresAt?: string | null;
  rotate?: boolean;
  expectedLinkId?: string | null;
  expectedRevision?: number | null;
};

export type CustomerPortalCreateLinkResult = {
  link: CustomerPortalLinkSummary;
  token: string | null;
  duplicate: boolean;
};

export type CustomerPortalUpdateLinkInput = {
  policyMode?: CustomerPortalOverrideMode;
  fieldPolicyOverride?: CustomerPortalFieldPolicy | null;
  noticeMode?: CustomerPortalOverrideMode;
  noticeOverride?: CustomerPortalNoticeInput | null;
  realtimeMode?: CustomerPortalOverrideMode;
  allowRealtimeImportOverride?: boolean | null;
  cutoffLocked?: boolean | null;
  showProductQuickPresets?: boolean | null;
  chatPermissionsMode?: CustomerPortalOverrideMode;
  chatPermissions?: readonly { roomId: string; permission: CustomerPortalChatPermission }[];
  linkId: string;
  expectedRevision: number;
  accessMode: CustomerPortalAccessMode;
  expiresAt?: string | null;
};

export type CustomerPortalRevokeLinkInput = {
  linkId: string;
  expectedRevision: number;
};

export type CustomerPortalSetLinkControlsInput = {
  linkId: string;
  expectedRevision: number;
  realtimeMode?: CustomerPortalOverrideMode;
  allowRealtimeImportOverride?: boolean | null;
  cutoffLocked?: boolean | null;
};

export type CustomerPortalSetChatPermissionsInput = {
  linkId: string;
  expectedRevision: number;
  permissions: readonly { roomId: string; permission: CustomerPortalChatPermission }[];
};

export type CustomerPortalAddResult = {
  taskIds: string[];
  revision: string;
  boothMetadata?: CustomerPortalBoothFillResult;
};

export type CustomerPortalEditResult = {
  taskId: string;
  taskVersion: string;
  revision: string;
};

export type CustomerPortalRemoveResult = {
  taskId: string;
  revision: string;
};

export type CustomerPortalTaskSummary = {
  total: number;
  recorded: number;
  purchased: number;
  partial: number;
  unavailable: number;
  cancelled: number;
  pendingAllocation: number;
  pending: number;
  boothCount: number;
  hallCount: number;
  lockedCount: number;
  editableCount: number;
  plannedMinor: bigint | null;
  plannedUnknown: number;
  actualMinor: bigint | null;
  actualUnknown: number;
};

export class CustomerPortalAccessError extends Error {
  constructor(message = '此分享链接无效、已过期或已被主办团队撤销。') {
    super(message);
    this.name = 'CustomerPortalAccessError';
  }
}

export class CustomerPortalReadOnlyError extends Error {
  constructor(message = '此分享链接当前为只读模式，无法新增、修改或删除需求。') {
    super(message);
    this.name = 'CustomerPortalReadOnlyError';
  }
}

export class CustomerPortalConflictError extends Error {
  constructor(message = '任务或摊位资料刚刚有更新，请刷新页面核对最新内容后重试。') {
    super(message);
    this.name = 'CustomerPortalConflictError';
  }
}

export class CustomerPortalLockedError extends Error {
  constructor(message = '该需求当前已锁定，无法修改或删除。') {
    super(message);
    this.name = 'CustomerPortalLockedError';
  }
}

export class CustomerPortalPolicyError extends CustomerPortalLockedError {
  constructor(message = '当前分享链接的填写规则或权限已调整，请刷新页面后重试。') {
    super(message);
    this.name = 'CustomerPortalPolicyError';
  }
}

export class CustomerPortalQuotaError extends Error {
  constructor(message = '图片上传已达数量或频率上限，请稍后再试或先移除未使用的附图。') {
    super(message);
    this.name = 'CustomerPortalQuotaError';
  }
}

export class CustomerPortalOverlapError extends Error {
  constructor(message = '所选摊位的合摊与独立半摊需求重叠，请核对摊位编号后重试。') {
    super(message);
    this.name = 'CustomerPortalOverlapError';
  }
}

const INVALID_PORTAL_ACCESS_MESSAGE = '此分享链接无效、已过期或已被主办团队撤销。';
const READ_ONLY_SERVER_MESSAGE = 'This share link is read-only.';
const DUPLICATE_CUSTOMER_NAME_SERVER_MESSAGE = 'A customer with this name already exists. Select the customer from the list.';
const SENSITIVE_IMAGE_QUERY_PARAM_RE = /token|signature|credential|expires|secret|apikey|auth|^sig$|^x-amz-|^x-goog-|^key$/i;
const PUBLIC_STORAGE_PATH_RE = /^\/storage\/v1\/(?:object|render\/image)\/public\/[^/]+\/.+/i;
const HTTPS_AUTHORITY_RE = /^https:\/\/([^/?#]+)(?:[/?#]|$)/i;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const LOWER_HEX_TOKEN_RE = /^[0-9a-f]{64}$/;
const ANY_CASE_HEX_TOKEN_RE = /^[0-9a-fA-F]{64}$/;
const PORTAL_HASH_RE = /^#portal=([0-9a-fA-F]{64})$/;
const TOKEN_HINT_RE = /^[0-9a-f]{4}$/;
const REVISION_RE = /^(0|[1-9]\d*)$/;
const POSITIVE_VERSION_RE = /^[1-9][0-9]{0,18}$/;
const CALENDAR_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TEXT_CONTROLS_RE = /[\u0000-\u001F\u007F-\u009F\uD800-\uDFFF]/u;
const NOTE_CONTROLS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uD800-\uDFFF]/u;
const PATHNAME_INVALID_RE = /[\s?#\\\u0000-\u001F\u007F-\u009F\uD800-\uDFFF]/u;

const EVENT_STATUSES = new Set<CustomerPortalEventStatus>([
  'draft',
  'prepared',
  'active',
  'settling',
  'closed',
  'archived',
]);
const ACCESS_MODES = new Set<CustomerPortalAccessMode>(['read_only', 'editable']);
const LINK_STATUSES = new Set<CustomerPortalLinkStatus>(['active', 'expired', 'revoked']);
const AUDIT_EVENT_KINDS = new Set<CustomerPortalAuditEvent['eventKind']>([
  'link_created',
  'link_rotated',
  'link_updated',
  'link_revoked',
  'portal_accessed',
  'demand_added',
  'demand_edited',
  'demand_removed',
  'chat_permissions_updated',
  'chat_message_sent',
  'intake_claimed',
  'intake_pin_set',
  'intake_pin_cleared',
  'intake_pin_recovered',
  'customer_identity_updated',
  'booth_metadata_filled',
]);
const SOURCE_TYPES = new Set<CustomerPortalSourceType>(['manual', 'portal', 'external_hub']);
const CHAT_PERMISSIONS = new Set<CustomerPortalChatPermission>(['none', 'read', 'write']);
const CHAT_ROOM_KINDS = new Set<CustomerPortalChatRoomKind>(['main', 'day', 'venue']);
const ACTOR_KINDS = new Set<CustomerPortalAuditEvent['actorKind']>(['manager', 'customer_portal']);
const EXECUTION_STATUSES = new Set<CustomerPortalTask['executionStatus']>([
  'assigned',
  'en_route',
  'queuing',
  'buying',
  'done',
]);
const RESULT_STATUSES = new Set<CustomerPortalTask['resultStatus']>([
  'not_recorded',
  'purchased',
  'partial',
  'unavailable',
  'cancelled',
]);
const PURCHASE_RESULTS = new Set<CustomerPortalPurchase['resultStatus']>([
  'purchased',
  'partial',
  'unavailable',
  'cancelled',
]);
const PROVISIONAL_RESULTS = new Set<NonNullable<CustomerPortalTask['provisional']>>([
  'partial',
  'unavailable',
]);
const LOCK_REASONS = new Set<CustomerPortalLockReason>([
  'event_closed',
  'event_finalized',
  'cutoff_locked',
  'realtime_import_disabled',
  'day_frozen',
  'task_done',
  'purchase_recorded',
  'provisional_marked',
  'pending_allocation',
  'settlement_transfer_locked',
]);

const LOCK_REASON_LABELS: Record<CustomerPortalLockReason, string> = {
  event_closed: '活动已结束或归档，暂不可修改',
  event_finalized: '活动已完成最终结算，暂不可修改',
  cutoff_locked: '主办团队已开启截单锁定，暂不可修改',
  realtime_import_disabled: '活动进行中已暂停即时直通改单，暂不可修改',
  day_frozen: '该活动日已冻结账目，暂不可修改',
  task_done: '该需求已标记完成，暂不可修改',
  purchase_recorded: '已有现场购买记录，暂不可修改',
  provisional_marked: '现场已标记少货或无货，暂不可修改',
  pending_allocation: '摊位整单购买待分配，暂不可修改',
  settlement_transfer_locked: '该需求存在待确认的跨日移账，暂不可修改',
};

const EVENT_KIND_LABELS: Record<CustomerPortalAuditEvent['eventKind'], string> = {
  link_created: '生成分享链接',
  link_rotated: '轮换分享链接',
  link_updated: '更新链接设置',
  link_revoked: '撤销分享链接',
  portal_accessed: '客户访问清单',
  demand_added: '客户新增需求',
  demand_edited: '客户修改需求',
  demand_removed: '客户删除需求',
  chat_permissions_updated: '更新聊天室授权',
  chat_message_sent: '客户发送聊天消息',
  intake_claimed: '公开招单领取专属链接',
  intake_pin_set: '客户设置 6 位找回码',
  intake_pin_cleared: '客户关闭 6 位找回码',
  intake_pin_recovered: '客户通过找回码恢复链接',
  customer_identity_updated: '更新客户名称或尾码',
  booth_metadata_filled: '客户补全摊位资料',
};

const portalCloudConfig = parseCloudConfig({
  VITE_SUPABASE_URL: typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_SUPABASE_URL
    : undefined,
  VITE_SUPABASE_PUBLISHABLE_KEY: typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
    : undefined,
  VITE_APP_ENVIRONMENT: typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_APP_ENVIRONMENT
    : undefined,
});

let anonClient: SupabaseClient | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(message);
  return value;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !CALENDAR_DAY_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && !value.startsWith('0000');
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isNullableMinor(value: unknown): value is number | null {
  return value === null || isNonNegativeSafeInt(value);
}

function isQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 1_000_000;
}

function isSnapshotQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;
}

function isPurchaseQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;
}

function isSafeHttpsImageUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 2048 || TEXT_CONTROLS_RE.test(value) || /[\s\\]/u.test(value)) {
    return false;
  }
  const authorityMatch = HTTPS_AUTHORITY_RE.exec(value);
  if (!authorityMatch || authorityMatch[1].includes('@')) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname || parsed.href.length > 2048) {
    return false;
  }
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    return false;
  }
  for (const pathCandidate of [parsed.pathname, decodedPath]) {
    if (/\/object\/sign(?:\/|$)/i.test(pathCandidate)) return false;
    if (/\/storage\/v1(?:\/|$)/i.test(pathCandidate)) {
      if (!PUBLIC_STORAGE_PATH_RE.test(pathCandidate) || /(?:^|\/)\.\.(?:\/|$)/.test(pathCandidate)) {
        return false;
      }
    }
  }
  for (const key of parsed.searchParams.keys()) {
    if (SENSITIVE_IMAGE_QUERY_PARAM_RE.test(key)) return false;
  }
  return true;
}

function decodeOptionalBoothInfoUrl(value: unknown, message: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error(message);
  const normalized = normalizeBoothInfoUrl(value);
  if (!normalized) throw new Error(message);
  return normalized;
}

function decodeNullableBoothInfoUrl(value: unknown, message: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error(message);
  const normalized = normalizeBoothInfoUrl(value);
  if (!normalized) throw new Error(message);
  return normalized;
}

function decodePairTuple(value: unknown, message: string): [string, string] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length !== 2
    || typeof value[0] !== 'string' || !value[0]
    || typeof value[1] !== 'string' || !value[1]) {
    throw new Error(message);
  }
  return [value[0], value[1]];
}

function decodeNumberingRule(value: unknown, message: string): NumberingRule | undefined {
  if (value === undefined || value === null) return undefined;
  const row = asRecord(value, message);
  if (Object.keys(row).length === 0) return undefined;
  if ((row.format !== 'hyphenated' && row.format !== 'compact')
    || typeof row.numberWidth !== 'number' || !Number.isSafeInteger(row.numberWidth) || row.numberWidth < 1 || row.numberWidth > 8) {
    throw new Error(message);
  }
  if (row.splitNumbering !== undefined && row.splitNumbering !== 'suffix' && row.splitNumbering !== 'increment') {
    throw new Error(message);
  }
  return {
    format: row.format,
    numberWidth: row.numberWidth,
    ...(row.splitNumbering ? { splitNumbering: row.splitNumbering } : {}),
  };
}

const FIELD_LABELS: Record<CustomerPortalConfigurableFieldKey, string> = {
  referenceUnitPriceMinor: '参考单价', maxUnitPriceMinor: '单价上限', priority: '优先级', note: '备注',
};
const FIELD_KEYS = Object.keys(FIELD_LABELS) as CustomerPortalConfigurableFieldKey[];

function fieldMode(value: unknown, message: string): CustomerPortalFieldMode {
  if (value !== 'hidden' && value !== 'optional' && value !== 'required') throw new Error(message);
  return value;
}

function decodePriorityList(value: unknown, message: string): DemandPriority[] {
  if (!Array.isArray(value) || !value.every(isDemandPriority) || new Set(value).size !== value.length) throw new Error(message);
  return normalizeAllowedPriorities(value);
}

const FIELD_POLICY_KEYS = new Set([
  'allowAdd',
  'allowRemove',
  'referenceUnitPriceMinor',
  'maxUnitPriceMinor',
  'priority',
  'allowedPriorities',
  'note',
  'aiAutofillEnabled',
  'allowedAiModels',
  'allowAiVision',
  'allowCatalogImageUpload',
]);

function decodeAiModelList(value: unknown, message: string): TweetAiModelId[] {
  if (
    !Array.isArray(value)
    || value.length > TWEET_AI_MODELS.length
    || !value.every(isTweetAiModelId)
    || new Set(value).size !== value.length
  ) {
    throw new Error(message);
  }
  return normalizeAllowedAiModels(value);
}

function decodeFieldPolicy(value: unknown, message: string): CustomerPortalFieldPolicy {
  const row = asRecord(value, message);
  if (Object.keys(row).some(key => !FIELD_POLICY_KEYS.has(key))) {
    throw new Error(message);
  }
  const allowed = Object.hasOwn(row, 'allowedPriorities') ? decodePriorityList(row.allowedPriorities, message) : undefined;
  if (allowed?.length === 0 && row.priority !== 'hidden') throw new Error(message);
  if (typeof row.allowAdd !== 'boolean' || typeof row.allowRemove !== 'boolean') {
    throw new Error(message);
  }
  const hasAiEnabled = Object.hasOwn(row, 'aiAutofillEnabled');
  if (hasAiEnabled && typeof row.aiAutofillEnabled !== 'boolean') throw new Error(message);
  const hasAiVision = Object.hasOwn(row, 'allowAiVision');
  if (hasAiVision && typeof row.allowAiVision !== 'boolean') throw new Error(message);
  const hasCatalogUpload = Object.hasOwn(row, 'allowCatalogImageUpload');
  if (hasCatalogUpload && typeof row.allowCatalogImageUpload !== 'boolean') throw new Error(message);
  const allowedAiModels = Object.hasOwn(row, 'allowedAiModels') ? decodeAiModelList(row.allowedAiModels, message) : undefined;
  return {
    ...(allowed ? { allowedPriorities: allowed } : {}),
    allowAdd: row.allowAdd, allowRemove: row.allowRemove,
    referenceUnitPriceMinor: fieldMode(row.referenceUnitPriceMinor, message),
    maxUnitPriceMinor: fieldMode(row.maxUnitPriceMinor, message),
    priority: fieldMode(row.priority, message), note: fieldMode(row.note, message),
    ...(hasAiEnabled ? { aiAutofillEnabled: row.aiAutofillEnabled as boolean } : {}),
    ...(allowedAiModels !== undefined ? { allowedAiModels } : {}),
    ...(hasAiVision ? { allowAiVision: row.allowAiVision as boolean } : {}),
    ...(hasCatalogUpload ? { allowCatalogImageUpload: row.allowCatalogImageUpload as boolean } : {}),
  };
}

function portalText(value: unknown, max: number, multiline: boolean, trim: boolean, message: string): string {
  if (typeof value !== 'string' || (multiline ? NOTE_CONTROLS_RE : TEXT_CONTROLS_RE).test(value)) throw new Error(message);
  const text = trim ? value.trim() : value;
  if ([...text].length > max) throw new Error(message);
  return text;
}

const imageUuidSegment = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const noticeImagePath = new RegExp(`^(?:${imageUuidSegment}/){3}${imageUuidSegment}\\.(?:jpg|jpeg|png|webp|gif)$`);

const demandImagePath = new RegExp(`^portal/(?:${imageUuidSegment}/){3}${imageUuidSegment}\\.(?:jpg|png|webp|gif)$`);
const demandImageExtensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' } as const;
const invalidImageResponse = '附图服务返回的数据无效，请刷新后重试。';

export function isCustomerPortalDemandImagePath(value: unknown): value is string {
  return typeof value === 'string' && demandImagePath.test(value);
}

function validateDemandImageList(value: unknown, message = '每项需求最多可附 6 张有效且不重复的图片。'): string[] {
  if (!Array.isArray(value) || value.length > CUSTOMER_PORTAL_MAX_DEMAND_IMAGES
    || !Array.from(value).every(isCustomerPortalDemandImagePath) || new Set(value).size !== value.length) throw new Error(message);
  return [...value];
}

function validateCatalogImageList(value: unknown, message = '每个摊位最多可补录 4 张有效且不重复的品书图。'): string[] {
  if (!Array.isArray(value) || value.length > CUSTOMER_PORTAL_MAX_CATALOG_IMAGES
    || !Array.from(value).every(isCustomerPortalDemandImagePath) || new Set(value).size !== value.length) throw new Error(message);
  return [...value];
}

export function sameCustomerPortalDemandImages(a: readonly string[] | null | undefined, b: readonly string[] | null | undefined) {
  return (a ?? []).length === (b ?? []).length && (a ?? []).every((path, index) => path === b?.[index]);
}

export function createCustomerPortalDemandImageDraft(discard: (paths: string[]) => void) {
  const pending = new Set<string>();
  return {
    add(path: string) { if (isCustomerPortalDemandImagePath(path)) pending.add(path); },
    commit(paths: readonly string[] = []) { for (const path of paths) pending.delete(path); },
    retain(paths: readonly string[] = []) {
      const removed = [...pending].filter(path => !paths.includes(path));
      for (const path of removed) pending.delete(path);
      if (removed.length) discard(removed);
    },
    pending: () => [...pending],
  };
}

// The Edge Function chooses the delivery origin from secrets. Accept an external grant only
// for the exact bucket and logical path returned by that authenticated response.
function externalPortalGrant(parsed: URL, rawPath: string, bucket: string, expectedPath?: string) {
  if (!expectedPath || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash ||
    rawPath !== parsed.pathname || !parsed.pathname.endsWith('/' + bucket + '/' + expectedPath)) return false;
  const q = parsed.searchParams;
  return (q.get('X-Amz-Algorithm') === 'AWS4-HMAC-SHA256' && /^[a-f0-9]{64}$/.test(q.get('X-Amz-Signature') ?? '')
    && !!q.get('X-Amz-Credential') && !!q.get('X-Amz-Date') && !!q.get('X-Amz-Expires'))
    || (!!q.get('Key-Pair-Id') && /^\d+$/.test(q.get('Expires') ?? '') && /^[a-zA-Z0-9~_-]+$/.test(q.get('Signature') ?? ''));
}

export function isSafePortalSignedImageUrl(client: SupabaseClient | null, url: unknown, expectedPath?: string): url is string {
  if (typeof url !== 'string' || url.length > 2048 || /[\s\\\u0000-\u001f\u007f-\u009f]/u.test(url)) return false;
  const raw = /^https?:\/\/([^/?#]+)(\/[^?#]*)\?/i.exec(url);
  if (!raw || raw[1].includes('@')) return false;
  try {
    const parsed = new URL(url);
    if (isCustomerPortalDemandImagePath(expectedPath) && externalPortalGrant(parsed, raw[2], CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET, expectedPath)) return true;
    const base = client?.['supabaseUrl'] || client?.['storageUrl'] || client?.['functionsUrl']
      || (portalCloudConfig.status === 'configured' ? portalCloudConfig.url : null);
    if (!base || parsed.origin !== new URL(base).origin || parsed.username || parsed.password) return false;
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) return false;
    const prefix = '/storage/v1/object/sign/' + CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET + '/';
    // Compare before URL normalization too, since the parser removes dot segments.
    if (raw[2] !== parsed.pathname || decodeURIComponent(parsed.pathname) !== parsed.pathname || !parsed.pathname.startsWith(prefix)) return false;
    const path = parsed.pathname.slice(prefix.length);
    return isCustomerPortalDemandImagePath(path) && (expectedPath === undefined || path === expectedPath)
      && !!parsed.searchParams.get('token')?.trim();
  } catch { return false; }
}

function validDemandMime(value: unknown): value is keyof typeof demandImageExtensions {
  return typeof value === 'string' && Object.hasOwn(demandImageExtensions, value);
}

async function portalImageRequest(client: SupabaseClient, token: string, body: FormData | { action: 'sign' | 'discard'; paths: string[]; roomId?: string },
  signal: AbortSignal, timeout: number, functionName = CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION) {
  const functionsUrl = client['functionsUrl'] ?? new URL('functions/v1', client['supabaseUrl'].replace(/\/?$/, '/'));
  const endpoint = String(functionsUrl).replace(/\/$/, '') + '/' + functionName;
  return withFieldRequestDeadline(signal, async deadline => {
    const headers = new Headers({ 'x-customer-portal-token': token });
    if (client['supabaseKey']) headers.set('apikey', client['supabaseKey']);
    if (!(body instanceof FormData)) headers.set('Content-Type', 'application/json');
    const response = await fetch(endpoint, {
      method: 'POST', headers, signal: deadline, redirect: 'error', credentials: 'omit',
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
    const row: unknown = await response.json().catch(() => null);
    deadline.throwIfAborted();
    if (!response.ok) {
      const code = isRecord(row) ? row.code : null;
      if (functionName === CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION && response.status === 403 && !(body instanceof FormData) && body.action === 'sign') throw new CustomerPortalAccessError();
      if (response.status === 429 || code === 'quota_exceeded') throw new CustomerPortalQuotaError();
      if (code === 'read_only') throw new CustomerPortalReadOnlyError();
      if (code === 'chat_read_only') throw new CustomerPortalReadOnlyError('当前聊天室未开放发言。');
      if (code === 'cutoff_locked') throw new CustomerPortalLockedError('主办团队已开启截单锁定，无法发送聊天图片。');
      if (code === 'room_unavailable') throw new CustomerPortalAccessError('当前聊天室未授权查看或已不可用。');
      if (code === 'policy_disabled') throw new CustomerPortalPolicyError();
      if (code === 'locked') throw new CustomerPortalLockedError();
      if (response.status === 403 || code === 'access_denied') throw new CustomerPortalAccessError();
      if (code === 'catalog_already_exists') throw new CustomerPortalConflictError('此摊位已有品书图，不重复追加。');
      if (response.status === 409 || code === 'conflict') throw new CustomerPortalConflictError();
      if (response.status === 413) throw new Error('附图超过 8 MiB，请缩小后重试。');
      if (response.status === 415) throw new Error('请选择内容与格式相符的 JPEG、PNG、WebP 或 GIF 图片。');
      if (response.status === 400) throw new Error('附图请求无效，请检查图片和所选任务。');
      throw new Error('附图服务暂时不可用，请稍后重试。');
    }
    return asRecord(row, invalidImageResponse);
  }, timeout);
}

export async function uploadCustomerPortalDemandImage(client: SupabaseClient, token: string, file: File,
  scope: CustomerPortalDemandImageUploadScope, signal: AbortSignal, options?: { hd?: boolean }): Promise<CustomerPortalDemandImageUploadResult> {
  signal.throwIfAborted();
  const normalized = normalizeTokenForRpc(token);
  const validAdd = scope?.mode === 'add' && !('taskId' in scope) && !('joinedBoothId' in scope)
    && (scope.boothId === undefined || isUuid(scope.boothId));
  const validEdit = scope?.mode === 'edit' && !('boothId' in scope) && !('joinedBoothId' in scope)
    && isUuid(scope.taskId);
  const validCatalog = scope?.mode === 'catalog' && !('taskId' in scope) && isUuid(scope.boothId)
    && (scope.joinedBoothId === undefined || (isUuid(scope.joinedBoothId) && scope.joinedBoothId.toLowerCase() !== scope.boothId.toLowerCase()));
  if (!scope || !(validAdd || validEdit || validCatalog)) throw new Error('请选择有效的摊位或任务。');
  const prepared = await prepareUploadImage(file, {
    profile: scope.mode === 'catalog' ? 'catalog-hd' : 'product',
    maxBytes: CUSTOMER_PORTAL_DEMAND_IMAGE_MAX_BYTES,
    hd: options?.hd,
  }, signal);
  if (!validDemandMime(prepared.type) || prepared.size < 1 || prepared.size > CUSTOMER_PORTAL_DEMAND_IMAGE_MAX_BYTES) {
    throw new Error('请选择 8 MiB 以内的 JPEG、PNG、WebP 或 GIF 图片。');
  }
  const form = new FormData();
  form.set('file', prepared, (prepared.name.replace(/\.[^.]*$/, '') || 'image') + '.' + demandImageExtensions[prepared.type]);
  form.set('mode', scope.mode);
  if (scope.mode === 'edit') form.set('taskId', scope.taskId);
  else if (scope.mode === 'catalog') {
    form.set('boothId', scope.boothId);
    if (scope.joinedBoothId !== undefined) form.set('joinedBoothId', scope.joinedBoothId);
  } else if (scope.boothId) form.set('boothId', scope.boothId);
  const row = await portalImageRequest(client, normalized, form, signal, 60_000);
  if (!isCustomerPortalDemandImagePath(row.path) || !isSafePortalSignedImageUrl(client, row.url, row.path)
    || !validDemandMime(row.mimeType) || !isNonNegativeSafeInt(row.size) || row.size < 1 || row.size > CUSTOMER_PORTAL_DEMAND_IMAGE_MAX_BYTES
    || !isTimestamp(row.expiresAt)) throw new Error(invalidImageResponse);
  return { path: row.path, url: row.url, mimeType: row.mimeType, size: row.size, expiresAt: row.expiresAt };
}

export async function signCustomerPortalDemandImages(client: SupabaseClient, token: string, paths: readonly string[],
  signal: AbortSignal): Promise<CustomerPortalSignedDemandImagesResult> {
  signal.throwIfAborted();
  const normalized = normalizeTokenForRpc(token);
  const unique = [...new Set(paths.filter(isCustomerPortalDemandImagePath))];
  const urls: Record<string, string> = {};
  let expiresAt: string | undefined;
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const row = await portalImageRequest(client, normalized, { action: 'sign', paths: chunk }, signal, 15_000);
    if (!isRecord(row.urls) || !isTimestamp(row.expiresAt)) throw new Error(invalidImageResponse);
    for (const path of chunk) {
      const url = row.urls[path];
      if (isSafePortalSignedImageUrl(client, url, path)) urls[path] = url;
    }
    if (!expiresAt || Date.parse(row.expiresAt) < Date.parse(expiresAt)) expiresAt = row.expiresAt;
  }
  return { urls, expiresAt: expiresAt ?? new Date(Date.now() + 600_000).toISOString() };
}

export async function discardCustomerPortalDemandImages(client: SupabaseClient, token: string, paths: readonly string[],
  signal: AbortSignal = new AbortController().signal): Promise<string[]> {
  try {
    signal.throwIfAborted();
    const normalized = normalizeTokenForRpc(token);
    const unique = [...new Set(paths.filter(isCustomerPortalDemandImagePath))];
    const discarded = new Set<string>();
    for (let i = 0; i < unique.length; i += 20) {
      const chunk = unique.slice(i, i + 20);
      const row = await portalImageRequest(client, normalized, { action: 'discard', paths: chunk }, signal, 15_000);
      if (!Array.isArray(row.discarded)) return [];
      for (const path of row.discarded) if (chunk.includes(path)) discarded.add(path);
    }
    return [...discarded];
  } catch { return []; }
}

function noticeText(row: Record<string, unknown>, enabled: boolean, trim: boolean, message: string) {
  const title = portalText(row.title, 120, false, trim, message);
  const body = portalText(row.body, 4000, true, trim, message);
  const images = row.images === undefined ? [] : row.images;
  if (!Array.isArray(images) || images.length > CUSTOMER_PORTAL_MAX_NOTICE_IMAGES
    || images.some(path => typeof path !== 'string' || !noticeImagePath.test(path))
    || new Set(images).size !== images.length) throw new Error(message);
  if (enabled && (!title.trim() || (!body.trim() && !images.length))) throw new Error(message);
  return { title, body, images: [...images] as string[] };
}

function noticeInput(value: unknown, message: string): CustomerPortalNoticeInput {
  const row = asRecord(value, message);
  if (typeof row.enabled !== 'boolean' || Object.keys(row).some(key => !['enabled', 'title', 'body', 'version', 'images'].includes(key))) {
    throw new Error(message);
  }
  return { enabled: row.enabled, ...noticeText(row, row.enabled, true, message) };
}

function decodeNotice(value: unknown, message: string): CustomerPortalNoticeConfig {
  const row = asRecord(value, message);
  if (Object.keys(row).some(key => !['enabled', 'title', 'body', 'version', 'images'].includes(key)) || typeof row.enabled !== 'boolean' || !isPortalCounter(row.version)
    || (row.enabled && row.version === 0)) throw new Error(message);
  return { enabled: row.enabled, ...noticeText(row, row.enabled, false, message), version: row.version };
}

function isPortalCounter(value: unknown): value is number {
  return isNonNegativeSafeInt(value) && value <= 2_147_483_647;
}

function isNoticeAck(value: unknown): value is Pick<CustomerPortalActiveNotice, 'version' | 'contentHash'> {
  return isRecord(value) && isPortalCounter(value.version) && value.version > 0
    && typeof value.contentHash === 'string' && LOWER_HEX_TOKEN_RE.test(value.contentHash);
}

function decodeActiveNotice(value: unknown, message: string): CustomerPortalActiveNotice | null {
  if (value == null) return null;
  const row = asRecord(value, message);
  const content = noticeText(row, true, false, message);
  if (!isNoticeAck(row) || Object.keys(row).some(key => !['title', 'body', 'version', 'contentHash', 'images'].includes(key))) throw new Error(message);
  return { ...content, version: row.version, contentHash: row.contentHash };
}

function expiryDays(value: unknown, message: string): number | null {
  if (value === null || (isNonNegativeSafeInt(value) && value >= 1 && value <= 365)) return value;
  throw new Error(message);
}

function profileName(value: unknown, message: string, trim = false): string {
  const name = portalText(value, 80, false, trim, message);
  if (!name.trim()) throw new Error(message);
  return name;
}

function defaultEventSettings(): CustomerPortalEventSettings {
  return {
    configured: false, revision: 0, defaultAccessMode: 'read_only', defaultExpiryDays: 30,
    allowRealtimeImport: true, cutoffLocked: false, showProductQuickPresets: true,
    fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, notice: { enabled: false, title: '', body: '', images: [], version: 0 },
    sourceProfileId: null, sourceProfileName: null, updatedAt: null,
  };
}

function decodeEventSettings(value: unknown, message: string): CustomerPortalEventSettings {
  const row = asRecord(value, message);
  const allowRealtimeImport = row.allowRealtimeImport === undefined ? true : row.allowRealtimeImport;
  const cutoffLocked = row.cutoffLocked === undefined ? false : row.cutoffLocked;
  const showProductQuickPresets = row.showProductQuickPresets === undefined ? true : row.showProductQuickPresets;
  if (typeof row.configured !== 'boolean' || !isPortalCounter(row.revision) || row.configured !== (row.revision > 0)
    || !ACCESS_MODES.has(row.defaultAccessMode as CustomerPortalAccessMode)
    || typeof allowRealtimeImport !== 'boolean' || typeof cutoffLocked !== 'boolean'
    || typeof showProductQuickPresets !== 'boolean'
    || (row.configured ? !isTimestamp(row.updatedAt) : row.updatedAt !== null)
    || (row.sourceProfileId !== null && !isUuid(row.sourceProfileId))
    || (row.sourceProfileId === null) !== (row.sourceProfileName === null)) throw new Error(message);
  const result: CustomerPortalEventSettings = {
    configured: row.configured, revision: row.revision, defaultAccessMode: row.defaultAccessMode as CustomerPortalAccessMode,
    defaultExpiryDays: expiryDays(row.defaultExpiryDays, message), allowRealtimeImport, cutoffLocked, showProductQuickPresets,
    ...(row.defaultChatPermissions === undefined ? {} : { defaultChatPermissions: decodeChatPermissionGrants(row.defaultChatPermissions, message, 200) }),
    ...(row.intakeDefaults === undefined ? {} : { intakeDefaults: decodeIntakeDefaults(row.intakeDefaults, message) }),
    fieldPolicy: decodeFieldPolicy(row.fieldPolicy, message),
    notice: decodeNotice(row.notice, message), updatedAt: row.updatedAt as string | null, sourceProfileId: row.sourceProfileId,
    sourceProfileName: row.sourceProfileName === null ? null : profileName(row.sourceProfileName, message),
  };
  if (!result.configured && (result.defaultAccessMode !== 'read_only' || result.defaultExpiryDays !== 30 || result.sourceProfileId !== null
    || result.defaultChatPermissions?.length || !result.allowRealtimeImport || result.cutoffLocked || !result.showProductQuickPresets
    || (result.intakeDefaults && !sameCustomerPortalIntakeDefaults(result.intakeDefaults, DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS))
    || !sameCustomerPortalFieldPolicy(result.fieldPolicy, DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY)
    || result.notice.version !== 0 || result.notice.enabled || result.notice.title || result.notice.body || result.notice.images.length)) throw new Error(message);
  return result;
}

function isOffsetDays(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= -365 && value <= 365;
}

function decodeProfile(value: unknown, message: string): CustomerPortalProfile {
  const row = asRecord(value, message);
  const notice = decodeNotice(row.notice, message);
  const allowRealtimeImport = row.allowRealtimeImport === undefined ? true : row.allowRealtimeImport;
  const cutoffLocked = row.cutoffLocked === undefined ? false : row.cutoffLocked;
  const showProductQuickPresets = row.showProductQuickPresets === undefined ? true : row.showProductQuickPresets;
  if (!isUuid(row.profileId) || typeof row.isDefault !== 'boolean' || !ACCESS_MODES.has(row.accessMode as CustomerPortalAccessMode)
    || typeof allowRealtimeImport !== 'boolean' || typeof cutoffLocked !== 'boolean'
    || typeof showProductQuickPresets !== 'boolean'
    || !isPortalCounter(row.revision) || row.revision < 1 || !isTimestamp(row.updatedAt)
    || notice.version > row.revision) throw new Error(message);
  const decodedDefaultExpiryDays = expiryDays(row.defaultExpiryDays, message);

  if (row.sourceEventId !== undefined && !isUuid(row.sourceEventId)) throw new Error(message);
  if (row.sourceEventName !== undefined && typeof row.sourceEventName !== 'string') throw new Error(message);
  if (row.scopeKind !== undefined && !isCustomerPortalProfileScopeKind(row.scopeKind)) throw new Error(message);
  if (row.expiryMode !== undefined && !isCustomerPortalProfileExpiryMode(row.expiryMode)) throw new Error(message);
  if (row.expiryExactAt !== undefined && row.expiryExactAt !== null && !isTimestamp(row.expiryExactAt)) throw new Error(message);
  if (row.expiryMode !== undefined) {
    if ((row.expiryMode === 'days') !== (decodedDefaultExpiryDays !== null)) throw new Error(message);
    if ((row.expiryMode === 'exact_datetime') !== (row.expiryExactAt !== null && row.expiryExactAt !== undefined)) throw new Error(message);
  }
  if (row.intakeChildExpiryMode !== undefined && !isCustomerPortalIntakeChildExpiryMode(row.intakeChildExpiryMode)) {
    throw new Error(message);
  }
  if (row.intakeChildExpiryOffsetDays !== undefined && !isOffsetDays(row.intakeChildExpiryOffsetDays)) {
    throw new Error(message);
  }
  const decodedIntakeChildDays = row.intakeChildExpiryDays === undefined
    ? undefined
    : expiryDays(row.intakeChildExpiryDays, message);
  if (row.intakeChildExpiryExactAt !== undefined && row.intakeChildExpiryExactAt !== null && !isTimestamp(row.intakeChildExpiryExactAt)) {
    throw new Error(message);
  }
  if (row.intakeChildExpiryMode !== undefined) {
    const childMode = row.intakeChildExpiryMode;
    const childDays = decodedIntakeChildDays ?? null;
    const childExact = (row.intakeChildExpiryExactAt as string | null | undefined) ?? null;
    const childOffset = (row.intakeChildExpiryOffsetDays as number | undefined) ?? 0;
    if (childDays !== null && childExact !== null) throw new Error(message);
    if (childMode === 'days' && childDays === null) throw new Error(message);
    if (childMode !== 'days' && childMode !== 'custom' && (childDays !== null || childExact !== null)) throw new Error(message);
    if (childMode !== 'follow_mother' && childMode !== 'inherit' && childOffset !== 0) throw new Error(message);
  }
  if (row.intakeShowTeamName !== undefined && typeof row.intakeShowTeamName !== 'boolean') throw new Error(message);
  if (row.intakeShowEventName !== undefined && typeof row.intakeShowEventName !== 'boolean') throw new Error(message);

  return {
    profileId: row.profileId,
    ...(row.sourceEventId === undefined ? {} : { sourceEventId: row.sourceEventId }),
    ...(row.sourceEventName === undefined ? {} : { sourceEventName: row.sourceEventName }),
    ...(row.scopeKind === undefined ? {} : { scopeKind: row.scopeKind }),
    name: profileName(row.name, message), description: portalText(row.description, 300, true, false, message),
    isDefault: row.isDefault, accessMode: row.accessMode as CustomerPortalAccessMode, defaultExpiryDays: decodedDefaultExpiryDays,
    ...(row.expiryMode === undefined ? {} : { expiryMode: row.expiryMode }),
    ...(row.expiryExactAt === undefined ? {} : { expiryExactAt: row.expiryExactAt as string | null }),
    ...(row.intakeChildExpiryMode === undefined ? {} : { intakeChildExpiryMode: row.intakeChildExpiryMode }),
    ...(row.intakeChildExpiryOffsetDays === undefined ? {} : { intakeChildExpiryOffsetDays: row.intakeChildExpiryOffsetDays }),
    ...(decodedIntakeChildDays === undefined ? {} : { intakeChildExpiryDays: decodedIntakeChildDays }),
    ...(row.intakeChildExpiryExactAt === undefined ? {} : { intakeChildExpiryExactAt: row.intakeChildExpiryExactAt as string | null }),
    ...(row.intakeShowTeamName === undefined ? {} : { intakeShowTeamName: row.intakeShowTeamName }),
    ...(row.intakeShowEventName === undefined ? {} : { intakeShowEventName: row.intakeShowEventName }),
    allowRealtimeImport, cutoffLocked, showProductQuickPresets,
    ...(row.defaultChatPermissions === undefined ? {} : { defaultChatPermissions: decodeChatPermissionGrants(row.defaultChatPermissions, message, 200) }),
    ...(row.intakeDefaults === undefined ? {} : { intakeDefaults: decodeIntakeDefaults(row.intakeDefaults, message) }),
    fieldPolicy: decodeFieldPolicy(row.fieldPolicy, message), notice, revision: row.revision, updatedAt: row.updatedAt,
  };
}

function decodeChatPermissionGrants(value: unknown, message: string, max = Infinity): CustomerPortalChatPermissionGrant[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw new Error(message);
  const seen = new Set<string>();
  return value.map(entry => {
    const item = asRecord(entry, message);
    if (Object.keys(item).length !== 2 || !isUuid(item.roomId) || seen.has(item.roomId.toLowerCase()) || (item.permission !== 'read' && item.permission !== 'write')) {
      throw new Error(message);
    }
    seen.add(item.roomId.toLowerCase());
    return { roomId: item.roomId, permission: item.permission };
  });
}

function decodeChatRoomOptions(value: unknown, message: string): CustomerPortalChatRoomOption[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(message);
  const seen = new Set<string>();
  return value.map(entry => {
    const item = asRecord(entry, message);
    if (!isUuid(item.id) || seen.has(item.id)
      || !CHAT_ROOM_KINDS.has(item.kind as CustomerPortalChatRoomKind)
      || (item.eventDay !== null && !isCalendarDay(item.eventDay))
      || (item.venueId !== null && !isUuid(item.venueId))
      || typeof item.label !== 'string'
      || typeof item.defaultLabel !== 'string'
      || (item.customName !== null && typeof item.customName !== 'string')) {
      throw new Error(message);
    }
    const kind = item.kind as CustomerPortalChatRoomKind;
    if (kind === 'venue' ? (item.venueId === null || item.eventDay === null)
      : (item.venueId !== null || (kind === 'main' && item.eventDay !== null))) {
      throw new Error(message);
    }
    seen.add(item.id);
    return {
      id: item.id,
      kind,
      eventDay: item.eventDay as string | null,
      venueId: item.venueId as string | null,
      label: item.label,
      defaultLabel: item.defaultLabel,
      customName: item.customName as string | null,
    };
  });
}

function decodeAuthorizedChatRooms(
  value: unknown,
  eventClosed: boolean,
  hasValidCustomerName: boolean,
  message: string,
): CustomerPortalAuthorizedChatRoom[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(message);
  const seen = new Set<string>();
  return value.map(entry => {
    const item = asRecord(entry, message);
    if (!isUuid(item.roomId) || seen.has(item.roomId)
      || !CHAT_ROOM_KINDS.has(item.kind as CustomerPortalChatRoomKind)
      || (item.eventDay !== null && !isCalendarDay(item.eventDay))
      || (item.venueId !== null && !isUuid(item.venueId))
      || typeof item.label !== 'string'
      || (item.permission !== 'read' && item.permission !== 'write')
      || typeof item.canSend !== 'boolean') {
      throw new Error(message);
    }
    const kind = item.kind as CustomerPortalChatRoomKind;
    if (kind === 'venue' ? (item.venueId === null || item.eventDay === null)
      : (item.venueId !== null || (kind === 'main' && item.eventDay !== null))) {
      throw new Error(message);
    }
    if (item.canSend && (item.permission !== 'write' || eventClosed || !hasValidCustomerName)) {
      throw new Error(message);
    }
    seen.add(item.roomId);
    return {
      roomId: item.roomId,
      kind,
      eventDay: item.eventDay as string | null,
      venueId: item.venueId as string | null,
      label: item.label,
      permission: item.permission,
      canSend: item.canSend,
    };
  });
}

function decodeLinkSummary(value: unknown, message: string): CustomerPortalLinkSummary {
  const row = asRecord(value, message);
  const rawToken = row.token === undefined ? null : row.token;
  if (!isUuid(row.linkId) || !isUuid(row.customerId)
    || typeof row.customerName !== 'string'
    || !ACCESS_MODES.has(row.accessMode as CustomerPortalAccessMode)
    || !LINK_STATUSES.has(row.status as CustomerPortalLinkStatus)
    || typeof row.tokenHint !== 'string' || !TOKEN_HINT_RE.test(row.tokenHint)
    || (rawToken !== null && (typeof rawToken !== 'string' || !isValidCustomerPortalToken(rawToken)
      || rawToken.slice(-4) !== row.tokenHint || row.status === 'revoked'))
    || (row.expiresAt !== null && !isTimestamp(row.expiresAt))
    || (row.revokedAt !== null && !isTimestamp(row.revokedAt))
    || !isTimestamp(row.createdAt)
    || !isTimestamp(row.updatedAt)
    || (row.lastAccessedAt !== null && !isTimestamp(row.lastAccessedAt))
    || (row.lastEditedAt !== null && !isTimestamp(row.lastEditedAt))
    || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 1) {
    throw new Error(message);
  }
  const status = row.status as CustomerPortalLinkStatus;
  if ((status === 'revoked') !== (row.revokedAt !== null)) {
    throw new Error(message);
  }
  const fieldPolicyOverride = row.fieldPolicyOverride == null ? null : decodeFieldPolicy(row.fieldPolicyOverride, message);
  const effectiveFieldPolicy = row.effectiveFieldPolicy === undefined ? DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY : decodeFieldPolicy(row.effectiveFieldPolicy, message);
  const noticeOverride = row.noticeOverride == null ? null : decodeNotice(row.noticeOverride, message);
  const effectiveNotice = decodeActiveNotice(row.effectiveNotice, message);
  if (fieldPolicyOverride && row.effectiveFieldPolicy !== undefined && !sameCustomerPortalFieldPolicy(fieldPolicyOverride, effectiveFieldPolicy)) {
    throw new Error(message);
  }
  if (noticeOverride && row.effectiveNotice !== undefined && (noticeOverride.enabled !== (effectiveNotice !== null)
    || (effectiveNotice && (noticeOverride.version !== effectiveNotice.version || noticeOverride.title !== effectiveNotice.title
      || !sameCustomerPortalNotice(noticeOverride, { ...effectiveNotice, enabled: true }))))) throw new Error(message);
  const allowRealtimeImportOverride = row.allowRealtimeImportOverride === undefined ? null : row.allowRealtimeImportOverride;
  if (allowRealtimeImportOverride !== null && typeof allowRealtimeImportOverride !== 'boolean') throw new Error(message);
  const effectiveAllowRealtimeImport = row.effectiveAllowRealtimeImport === undefined
    ? (allowRealtimeImportOverride ?? true)
    : row.effectiveAllowRealtimeImport;
  if (typeof effectiveAllowRealtimeImport !== 'boolean') throw new Error(message);
  if (allowRealtimeImportOverride !== null && row.effectiveAllowRealtimeImport !== undefined
    && allowRealtimeImportOverride !== effectiveAllowRealtimeImport) throw new Error(message);
  const cutoffLocked = row.cutoffLocked === undefined ? false : row.cutoffLocked;
  if (typeof cutoffLocked !== 'boolean') throw new Error(message);
  const effectiveCutoffLocked = row.effectiveCutoffLocked === undefined ? cutoffLocked : row.effectiveCutoffLocked;
  if (typeof effectiveCutoffLocked !== 'boolean') throw new Error(message);
  if (cutoffLocked && !effectiveCutoffLocked) throw new Error(message);
  const showProductQuickPresets = row.showProductQuickPresets === undefined ? true : row.showProductQuickPresets;
  if (typeof showProductQuickPresets !== 'boolean') throw new Error(message);
  const effectiveShowProductQuickPresets = row.effectiveShowProductQuickPresets === undefined
    ? showProductQuickPresets
    : row.effectiveShowProductQuickPresets;
  if (typeof effectiveShowProductQuickPresets !== 'boolean') throw new Error(message);
  if (row.chatPermissionsOverride !== undefined && typeof row.chatPermissionsOverride !== 'boolean') throw new Error(message);
  const chatPermissions = decodeChatPermissionGrants(row.chatPermissions, message);
  const sourceIntakeId = row.sourceIntakeId === undefined ? undefined : row.sourceIntakeId;
  if (sourceIntakeId !== undefined && sourceIntakeId !== null && !isUuid(sourceIntakeId)) throw new Error(message);
  const sourceIntakeLabel = row.sourceIntakeLabel === undefined ? undefined : row.sourceIntakeLabel;
  if (sourceIntakeLabel !== undefined && sourceIntakeLabel !== null && typeof sourceIntakeLabel !== 'string') throw new Error(message);
  if (row.hasRecoveryPin !== undefined && typeof row.hasRecoveryPin !== 'boolean') throw new Error(message);
  if (row.recoveryPinLocked !== undefined && typeof row.recoveryPinLocked !== 'boolean') throw new Error(message);
  const customerIdentity = row.customerIdentity === undefined ? undefined : decodeCustomerIdentity(row.customerIdentity, message);
  return {
    fieldPolicyOverride, effectiveFieldPolicy, noticeOverride, effectiveNotice,
    allowRealtimeImportOverride, effectiveAllowRealtimeImport, cutoffLocked, effectiveCutoffLocked,
    showProductQuickPresets, effectiveShowProductQuickPresets, chatPermissions,
    ...(row.chatPermissionsOverride === undefined ? {} : { chatPermissionsOverride: row.chatPermissionsOverride }),
    ...(sourceIntakeId === undefined ? {} : { sourceIntakeId: sourceIntakeId as string | null }),
    ...(sourceIntakeLabel === undefined ? {} : { sourceIntakeLabel: sourceIntakeLabel as string | null }),
    ...(row.hasRecoveryPin === undefined ? {} : { hasRecoveryPin: row.hasRecoveryPin }),
    ...(row.recoveryPinLocked === undefined ? {} : { recoveryPinLocked: row.recoveryPinLocked }),
    ...(customerIdentity === undefined ? {} : { customerIdentity }),
    linkId: row.linkId,
    customerId: row.customerId,
    customerName: row.customerName,
    accessMode: row.accessMode as CustomerPortalAccessMode,
    status,
    token: rawToken,
    tokenHint: row.tokenHint,
    expiresAt: row.expiresAt as string | null,
    revokedAt: row.revokedAt as string | null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastAccessedAt: row.lastAccessedAt as string | null,
    lastEditedAt: row.lastEditedAt as string | null,
    revision: row.revision,
  };
}

const INTAKE_STATUSES = new Set<CustomerPortalIntakeStatus>([
  'active', 'full', 'visit_limit_reached', 'expired', 'revoked',
]);
const INTAKE_VERIFICATION_MODES = new Set<CustomerPortalIntakeVerificationMode>(['none', 'passcode', 'qa']);
const INTAKE_CHILD_EXPIRY_MODES = new Set<CustomerPortalIntakeChildExpiryMode>([
  'inherit', 'follow_mother', 'until_event_end', 'days', 'never', 'custom',
]);

export function decodeCustomerPortalIntakeLinkSummary(
  value: unknown,
  message = '公开招单链接资料无法识别，请刷新重试。',
): CustomerPortalTypedIntakeLinkSummary {
  const row = asRecord(value, message);
  const rawToken = row.token === undefined ? null : row.token;
  const childExpiryOffsetDays = row.childExpiryOffsetDays === undefined ? 0 : row.childExpiryOffsetDays;
  const childExpiryExactAt = row.childExpiryExactAt === undefined ? null : row.childExpiryExactAt;
  const showTeamName = row.showTeamName === undefined ? false : row.showTeamName;
  const showEventName = row.showEventName === undefined ? true : row.showEventName;
  if (
    !isUuid(row.intakeId)
    || typeof row.label !== 'string'
    || !INTAKE_STATUSES.has(row.status as CustomerPortalIntakeStatus)
    || typeof row.tokenHint !== 'string' || !TOKEN_HINT_RE.test(row.tokenHint)
    || (rawToken !== null && (typeof rawToken !== 'string' || !isValidCustomerPortalToken(rawToken)
      || rawToken.slice(-4) !== row.tokenHint || row.status === 'revoked'))
    || (row.expiresAt !== null && !isTimestamp(row.expiresAt))
    || (row.revokedAt !== null && !isTimestamp(row.revokedAt))
    || !isNonNegativeSafeInt(row.maxClaims) || !isNonNegativeSafeInt(row.claimCount)
    || !isNonNegativeSafeInt(row.maxVisits) || !isNonNegativeSafeInt(row.visitCount)
    || !isNonNegativeSafeInt(row.activeSpawnedCount) || !isNonNegativeSafeInt(row.spawnedWithRecordedCount)
    || !INTAKE_VERIFICATION_MODES.has(row.verificationMode as CustomerPortalIntakeVerificationMode)
    || typeof row.verificationQuestion !== 'string'
    || typeof row.passcode !== 'string'
    || !Array.isArray(row.answers) || !row.answers.every(a => typeof a === 'string')
    || !ACCESS_MODES.has(row.accessMode as CustomerPortalAccessMode)
    || !INTAKE_CHILD_EXPIRY_MODES.has(row.childExpiryMode as CustomerPortalIntakeChildExpiryMode)
    || (row.childExpiryDays !== null && (!isNonNegativeSafeInt(row.childExpiryDays) || row.childExpiryDays < 1 || row.childExpiryDays > 365))
    || !isOffsetDays(childExpiryOffsetDays)
    || (childExpiryExactAt !== null && !isTimestamp(childExpiryExactAt))
    || typeof showTeamName !== 'boolean'
    || typeof showEventName !== 'boolean'
    || (row.allowRealtimeImportOverride !== null && typeof row.allowRealtimeImportOverride !== 'boolean')
    || typeof row.cutoffLocked !== 'boolean'
    || typeof row.chatPermissionsOverride !== 'boolean'
    || (row.lastClaimedAt !== null && !isTimestamp(row.lastClaimedAt))
    || (row.lastVisitedAt !== null && !isTimestamp(row.lastVisitedAt))
    || !isTimestamp(row.createdAt)
    || !isTimestamp(row.updatedAt)
    || !isPortalCounter(row.revision) || row.revision < 1
  ) {
    throw new Error(message);
  }
  const childExpiryMode = row.childExpiryMode as CustomerPortalIntakeChildExpiryMode;
  const childExpiryDays = row.childExpiryDays as number | null;
  if (childExpiryMode === 'days') {
    if (childExpiryDays === null || childExpiryExactAt !== null || childExpiryOffsetDays !== 0) throw new Error(message);
  } else if (childExpiryMode === 'custom') {
    if ((childExpiryDays !== null && childExpiryExactAt !== null) || childExpiryOffsetDays !== 0) throw new Error(message);
  } else if (childExpiryMode === 'follow_mother' || childExpiryMode === 'inherit') {
    if (childExpiryDays !== null || childExpiryExactAt !== null) throw new Error(message);
  } else {
    if (childExpiryDays !== null || childExpiryExactAt !== null || childExpiryOffsetDays !== 0) throw new Error(message);
  }
  const fieldPolicyOverride = row.fieldPolicyOverride == null ? null : decodeFieldPolicy(row.fieldPolicyOverride, message);
  const effectiveFieldPolicy = decodeFieldPolicy(row.effectiveFieldPolicy, message);
  const showProductQuickPresets = row.showProductQuickPresets === undefined ? true : row.showProductQuickPresets;
  if (typeof showProductQuickPresets !== 'boolean') throw new Error(message);
  const effectiveShowProductQuickPresets = row.effectiveShowProductQuickPresets === undefined
    ? showProductQuickPresets
    : row.effectiveShowProductQuickPresets;
  if (typeof effectiveShowProductQuickPresets !== 'boolean') throw new Error(message);
  const noticeOverride = row.noticeOverride == null ? null : decodeNotice(row.noticeOverride, message);
  const effectiveNotice = decodeActiveNotice(row.effectiveNotice, message);
  const chatPermissions = decodeChatPermissionGrants(row.chatPermissions, message, 200);
  const effectiveChatPermissions = decodeChatPermissionGrants(row.effectiveChatPermissions, message, 200);
  return {
    intakeId: row.intakeId,
    label: row.label,
    status: row.status as CustomerPortalIntakeStatus,
    token: rawToken,
    tokenHint: row.tokenHint,
    expiresAt: row.expiresAt as string | null,
    revokedAt: row.revokedAt as string | null,
    maxClaims: row.maxClaims,
    claimCount: row.claimCount,
    maxVisits: row.maxVisits,
    visitCount: row.visitCount,
    activeSpawnedCount: row.activeSpawnedCount,
    spawnedWithRecordedCount: row.spawnedWithRecordedCount,
    verificationMode: row.verificationMode as CustomerPortalIntakeVerificationMode,
    verificationQuestion: row.verificationQuestion,
    passcode: row.passcode,
    answers: [...row.answers],
    accessMode: row.accessMode as CustomerPortalAccessMode,
    childExpiryMode,
    childExpiryDays,
    childExpiryOffsetDays,
    childExpiryExactAt: childExpiryExactAt as string | null,
    showTeamName,
    showEventName,
    allowRealtimeImportOverride: row.allowRealtimeImportOverride as boolean | null,
    cutoffLocked: row.cutoffLocked,
    showProductQuickPresets,
    effectiveShowProductQuickPresets,
    fieldPolicyOverride,
    effectiveFieldPolicy,
    noticeOverride,
    effectiveNotice,
    chatPermissionsOverride: row.chatPermissionsOverride,
    chatPermissions,
    effectiveChatPermissions,
    lastClaimedAt: row.lastClaimedAt as string | null,
    lastVisitedAt: row.lastVisitedAt as string | null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    revision: row.revision,
  };
}

function decodeLinksResponse(value: unknown, expectedEventId: string): CustomerPortalLinksResponse {
  const message = '分享链接列表资料无法识别，请刷新重试。';
  const row = asRecord(value, message);
  const supportsIntakeUntilEventEnd = row.eventEndsAt !== undefined && Array.isArray(row.extendedIntakeLinks);
  if (row.eventId !== expectedEventId
    || (row.teamName !== undefined && typeof row.teamName !== 'string')
    || (row.eventStartsAt !== undefined && row.eventStartsAt !== null && !isTimestamp(row.eventStartsAt))
    || (row.eventEndsAt !== undefined && row.eventEndsAt !== null && !isTimestamp(row.eventEndsAt))
    || (row.eventDays !== undefined && (!Array.isArray(row.eventDays) || !row.eventDays.every(isCalendarDay)))
    || (row.teamProfiles !== undefined && !Array.isArray(row.teamProfiles))
    || (row.extendedIntakeLinks !== undefined && !Array.isArray(row.extendedIntakeLinks))
    || (row.v050IntakeLinks !== undefined && !Array.isArray(row.v050IntakeLinks))
    || typeof row.eventName !== 'string' || !row.eventName.trim()
    || !EVENT_STATUSES.has(row.eventStatus as CustomerPortalEventStatus)
    || !Array.isArray(row.customers)
    || !Array.isArray(row.links)
    || !Array.isArray(row.recentEvents)) {
    throw new Error(message);
  }

  const seenCustomers = new Set<string>();
  const customers: CustomerPortalCustomerRow[] = row.customers.map(entry => {
    const item = asRecord(entry, message);
    if (!isUuid(item.customerId) || seenCustomers.has(item.customerId)
      || typeof item.customerName !== 'string'
      || typeof item.sourceSystem !== 'string'
      || !isNonNegativeSafeInt(item.taskCount)
      || !isNonNegativeSafeInt(item.recordedCount)
      || item.recordedCount > item.taskCount) {
      throw new Error(message);
    }
    seenCustomers.add(item.customerId);
    const activeLink = item.activeLink === null ? null : decodeLinkSummary(item.activeLink, message);
    if (activeLink && activeLink.customerId !== item.customerId) {
      throw new Error(message);
    }
    const customerIdentity = item.customerIdentity === undefined ? undefined : decodeCustomerIdentity(item.customerIdentity, message);
    return {
      customerId: item.customerId,
      customerName: item.customerName,
      ...(customerIdentity === undefined ? {} : { customerIdentity }),
      sourceSystem: item.sourceSystem,
      taskCount: item.taskCount,
      recordedCount: item.recordedCount,
      activeLink,
    };
  });

  const seenLinks = new Set<string>();
  const links: CustomerPortalLinkSummary[] = row.links.map(entry => {
    const summary = decodeLinkSummary(entry, message);
    if (seenLinks.has(summary.linkId)) throw new Error(message);
    seenLinks.add(summary.linkId);
    return summary;
  });

  const decodeAuditEvents = (entries: readonly unknown[]): CustomerPortalAuditEvent[] => {
    const seenEvents = new Set<string>();
    return entries.map(entry => {
      const item = asRecord(entry, message);
      if (!isUuid(item.id) || seenEvents.has(item.id)
        || (item.linkId !== null && !isUuid(item.linkId)) || !isUuid(item.customerId)
        || typeof item.customerName !== 'string'
        || !AUDIT_EVENT_KINDS.has(item.eventKind as CustomerPortalAuditEvent['eventKind'])
        || !ACTOR_KINDS.has(item.actorKind as CustomerPortalAuditEvent['actorKind'])
        || typeof item.actorName !== 'string'
        || !isRecord(item.details)
        || !isTimestamp(item.occurredAt)) {
        throw new Error(message);
      }
      seenEvents.add(item.id);
      return {
        id: item.id,
        linkId: item.linkId as string | null,
        customerId: item.customerId,
        customerName: item.customerName,
        eventKind: item.eventKind as CustomerPortalAuditEvent['eventKind'],
        actorKind: item.actorKind as CustomerPortalAuditEvent['actorKind'],
        actorName: item.actorName,
        details: { ...item.details },
        occurredAt: item.occurredAt,
      };
    });
  };

  if (row.extendedRecentEvents !== undefined && !Array.isArray(row.extendedRecentEvents)) {
    throw new Error(message);
  }
  if (row.intakeRecentEvents !== undefined && !Array.isArray(row.intakeRecentEvents)) {
    throw new Error(message);
  }
  if (row.boothMetadataRecentEvents !== undefined && !Array.isArray(row.boothMetadataRecentEvents)) {
    throw new Error(message);
  }
  const baseAuditEvents = decodeAuditEvents(
    Array.isArray(row.extendedRecentEvents) ? row.extendedRecentEvents : row.recentEvents,
  );
  const intakeAuditEvents = Array.isArray(row.intakeRecentEvents)
    ? decodeAuditEvents(row.intakeRecentEvents)
    : [];
  const boothMetadataAuditEvents = Array.isArray(row.boothMetadataRecentEvents)
    ? decodeAuditEvents(row.boothMetadataRecentEvents)
    : [];
  const recentEvents = intakeAuditEvents.length === 0 && boothMetadataAuditEvents.length === 0
    ? baseAuditEvents
    : (() => {
        const mergedEventsMap = new Map<string, CustomerPortalAuditEvent>();
        for (const event of baseAuditEvents) mergedEventsMap.set(event.id, event);
        for (const event of intakeAuditEvents) mergedEventsMap.set(event.id, event);
        for (const event of boothMetadataAuditEvents) mergedEventsMap.set(event.id, event);
        return [...mergedEventsMap.values()]
          .sort((a, b) => (Date.parse(b.occurredAt) - Date.parse(a.occurredAt)) || a.id.localeCompare(b.id))
          .slice(0, 50);
      })();

  const { isTeamMember = false, profiles: rawProfiles = [] } = row;
  if (typeof isTeamMember !== 'boolean' || !Array.isArray(rawProfiles) || rawProfiles.length > 90) throw new Error(message);
  const profiles = rawProfiles.map(profile => decodeProfile(profile, message));
  if (new Set(profiles.map(profile => profile.profileId)).size !== profiles.length) throw new Error(message);
  const scopeCounts = new Map<CustomerPortalProfileScopeKind, number>();
  const scopeDefaults = new Map<CustomerPortalProfileScopeKind, number>();
  for (const profile of profiles) {
    const scope = profile.scopeKind ?? 'existing_customer';
    const nextCount = (scopeCounts.get(scope) ?? 0) + 1;
    if (nextCount > 30) throw new Error(message);
    scopeCounts.set(scope, nextCount);
    if (profile.isDefault) {
      const nextDefaults = (scopeDefaults.get(scope) ?? 0) + 1;
      if (nextDefaults > 1) throw new Error(message);
      scopeDefaults.set(scope, nextDefaults);
    }
  }
  const teamProfiles = row.teamProfiles === undefined
    ? undefined
    : (() => {
        const decoded = (row.teamProfiles as unknown[]).map(profile => decodeProfile(profile, message));
        if (new Set(decoded.map(profile => profile.profileId)).size !== decoded.length) throw new Error(message);
        const eventScopeDefaults = new Map<string, number>();
        for (const profile of decoded) {
          if (profile.isDefault) {
            const key = `${(profile.sourceEventId ?? expectedEventId).toLowerCase()}:${profile.scopeKind ?? 'existing_customer'}`;
            const nextDefaults = (eventScopeDefaults.get(key) ?? 0) + 1;
            if (nextDefaults > 1) throw new Error(message);
            eventScopeDefaults.set(key, nextDefaults);
          }
        }
        return decoded;
      })();
  const chatRooms = decodeChatRoomOptions(row.chatRooms, message);
  const eventSettingsRaw = isRecord(row.eventSettings) ? row.eventSettings : null;
  const supportsStage8fControls = Array.isArray(row.chatRooms)
    || typeof eventSettingsRaw?.allowRealtimeImport === 'boolean';
  const rawIntakeLinks = Array.isArray(row.v050IntakeLinks)
    ? row.v050IntakeLinks
    : Array.isArray(row.extendedIntakeLinks)
      ? row.extendedIntakeLinks
      : row.intakeLinks;
  const supportsPublicIntake = Array.isArray(rawIntakeLinks);
  const intakeLinks: CustomerPortalTypedIntakeLinkSummary[] = supportsPublicIntake
    ? rawIntakeLinks.map(entry => decodeCustomerPortalIntakeLinkSummary(entry, message))
    : [];
  const supportsPortalV050Controls = teamProfiles !== undefined
    && Array.isArray(row.v050IntakeLinks)
    && row.teamName !== undefined
    && row.eventStartsAt !== undefined
    && row.eventDays !== undefined;
  return {
    isTeamMember, supportsStage8fControls, supportsStage8mControls: Array.isArray(eventSettingsRaw?.defaultChatPermissions),
    supportsProductQuickPresets: typeof eventSettingsRaw?.showProductQuickPresets === 'boolean',
    supportsPublicIntake, intakeLinks,
    supportsIntakeUntilEventEnd,
    supportsPortalV050Controls,
    ...(row.teamName !== undefined ? { teamName: row.teamName as string } : {}),
    ...(row.eventStartsAt !== undefined ? { eventStartsAt: row.eventStartsAt as string | null } : {}),
    ...(row.eventEndsAt !== undefined ? { eventEndsAt: row.eventEndsAt as string | null } : {}),
    ...(row.eventDays !== undefined ? { eventDays: [...(row.eventDays as string[])] } : {}),
    profiles,
    ...(teamProfiles !== undefined ? { teamProfiles } : {}),
    chatRooms,
    eventSettings: row.eventSettings === undefined ? defaultEventSettings() : decodeEventSettings(row.eventSettings, message),
    eventId: row.eventId,
    eventName: row.eventName,
    eventPriorityMode: decodeEventPriorityMode(row.eventPriorityMode),
    supportsPriorityControls: row.eventPriorityMode !== undefined,
    eventStatus: row.eventStatus as CustomerPortalEventStatus,
    customers,
    links,
    recentEvents,
  };
}

function decodeOptionalExistingProducts(value: unknown, message: string): BoothExistingProductSource[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new Error(message);
  return value.map(entry => {
    const item = asRecord(entry, message);
    if (typeof item.name !== 'string' || !item.name.trim()) throw new Error(message);
    if (item.referenceUnitPriceMinor !== null && item.referenceUnitPriceMinor !== undefined
      && !isNonNegativeSafeInt(item.referenceUnitPriceMinor)) {
      throw new Error(message);
    }
    if (item.priceConflict !== undefined && typeof item.priceConflict !== 'boolean') {
      throw new Error(message);
    }
    return {
      name: item.name,
      referenceUnitPriceMinor: item.referenceUnitPriceMinor === undefined ? null : item.referenceUnitPriceMinor,
      ...(item.priceConflict ? { priceConflict: true } : {}),
    };
  });
}

function decodePortalCatalog(value: unknown, message: string): CustomerPortalCatalog {
  const row = asRecord(value, message);
  if (!Array.isArray(row.days) || !row.days.every(day => day === null || isCalendarDay(day))
    || typeof row.canAdd !== 'boolean'
    || !Array.isArray(row.halls)) {
    throw new Error(message);
  }
  const halls: CustomerPortalCatalogHall[] = row.halls.map(entry => {
    const hall = asRecord(entry, message);
    if (typeof hall.id !== 'string' || !hall.id
      || (hall.day !== null && !isCalendarDay(hall.day))
      || typeof hall.name !== 'string'
      || typeof hall.venueName !== 'string'
      || (hall.mapId !== null && typeof hall.mapId !== 'string')
      || typeof hall.canAdd !== 'boolean'
      || !Array.isArray(hall.booths)) {
      throw new Error(message);
    }
    const numbering = decodeNumberingRule(hall.numbering, message);
    const booths: CustomerPortalCatalogBooth[] = hall.booths.map(boothEntry => {
      const booth = asRecord(boothEntry, message);
      if (typeof booth.id !== 'string' || !booth.id
        || typeof booth.code !== 'string' || !booth.code
        || typeof booth.prefix !== 'string'
        || !isNonNegativeSafeInt(booth.number)
        || typeof booth.suffix !== 'string'
        || (booth.cellId !== undefined && booth.cellId !== null && typeof booth.cellId !== 'string')
        || (booth.hasIndependentTasks !== undefined && typeof booth.hasIndependentTasks !== 'boolean')
        || (booth.boothName !== undefined && booth.boothName !== null && typeof booth.boothName !== 'string')
        || (booth.hasCatalogImages !== undefined && typeof booth.hasCatalogImages !== 'boolean')) {
        throw new Error(message);
      }
      const boothInfoUrl = decodeOptionalBoothInfoUrl(booth.boothInfoUrl, message);
      const existingProducts = decodeOptionalExistingProducts(booth.existingProducts, message);
      let joinedBooth: CustomerPortalCatalogJoinedBooth | undefined;
      if (booth.joinedBooth !== undefined && booth.joinedBooth !== null) {
        const joined = asRecord(booth.joinedBooth, message);
        const boothIds = decodePairTuple(joined.boothIds, message);
        const boothCodes = decodePairTuple(joined.boothCodes, message);
        if (typeof joined.id !== 'string' || !joined.id
          || typeof joined.code !== 'string' || !joined.code
          || !boothIds || !boothCodes
          || typeof joined.hasTasks !== 'boolean'
          || (joined.boothName !== undefined && joined.boothName !== null && typeof joined.boothName !== 'string')
          || (joined.hasCatalogImages !== undefined && typeof joined.hasCatalogImages !== 'boolean')) {
          throw new Error(message);
        }
        const joinedInfoUrl = decodeOptionalBoothInfoUrl(joined.boothInfoUrl, message);
        const joinedProducts = decodeOptionalExistingProducts(joined.existingProducts, message);
        joinedBooth = {
          id: joined.id,
          code: joined.code,
          boothIds,
          boothCodes,
          hasTasks: joined.hasTasks,
          ...(joined.boothName !== undefined ? { boothName: joined.boothName as string | null } : {}),
          ...(joinedInfoUrl !== undefined ? { boothInfoUrl: joinedInfoUrl } : {}),
          ...(joined.hasCatalogImages !== undefined ? { hasCatalogImages: joined.hasCatalogImages } : {}),
          ...(joinedProducts !== undefined ? { existingProducts: joinedProducts } : {}),
        };
      }
      return {
        id: booth.id,
        code: booth.code,
        prefix: booth.prefix,
        number: booth.number,
        suffix: booth.suffix,
        ...(typeof booth.cellId === 'string' ? { cellId: booth.cellId } : {}),
        ...(booth.hasIndependentTasks !== undefined ? { hasIndependentTasks: booth.hasIndependentTasks } : {}),
        ...(booth.boothName !== undefined ? { boothName: booth.boothName as string | null } : {}),
        ...(boothInfoUrl !== undefined ? { boothInfoUrl } : {}),
        ...(booth.hasCatalogImages !== undefined ? { hasCatalogImages: booth.hasCatalogImages } : {}),
        ...(existingProducts !== undefined ? { existingProducts } : {}),
        ...(joinedBooth ? { joinedBooth } : {}),
      };
    });
    return {
      id: hall.id,
      day: hall.day as string | null,
      name: hall.name,
      venueName: hall.venueName,
      mapId: hall.mapId as string | null,
      ...(numbering ? { numbering } : {}),
      canAdd: hall.canAdd,
      booths,
    };
  });

  return {
    days: [...(row.days as (string | null)[])],
    canAdd: row.canAdd,
    halls,
  };
}

function decodePortalSnapshot(value: unknown): CustomerPortalSnapshot {
  const message = '客户清单资料无法识别，请刷新页面重试。';
  const root = asRecord(value, message);
  const portalRaw = asRecord(root.portal, message);
  const allowRealtimeImport = portalRaw.allowRealtimeImport === undefined ? true : portalRaw.allowRealtimeImport;
  const cutoffLocked = portalRaw.cutoffLocked === undefined ? false : portalRaw.cutoffLocked;
  const writeLockReason = portalRaw.writeLockReason === undefined ? null : portalRaw.writeLockReason;
  const showEventName = portalRaw.showEventName === undefined ? true : portalRaw.showEventName;
  if (!isUuid(portalRaw.linkId)
    || typeof showEventName !== 'boolean'
    || typeof portalRaw.eventName !== 'string' || (showEventName && !portalRaw.eventName.trim())
    || !EVENT_STATUSES.has(portalRaw.eventStatus as CustomerPortalEventStatus)
    || (portalRaw.chatImagesSupported !== undefined && typeof portalRaw.chatImagesSupported !== 'boolean')
    || typeof portalRaw.eventClosed !== 'boolean'
    || typeof portalRaw.eventFinalized !== 'boolean'
    || typeof portalRaw.customerName !== 'string'
    || !ACCESS_MODES.has(portalRaw.accessMode as CustomerPortalAccessMode)
    || typeof portalRaw.effectiveCanEdit !== 'boolean'
    || typeof allowRealtimeImport !== 'boolean'
    || typeof cutoffLocked !== 'boolean'
    || (writeLockReason !== null && !LOCK_REASONS.has(writeLockReason as CustomerPortalLockReason))
    || (portalRaw.expiresAt !== null && !isTimestamp(portalRaw.expiresAt))
    || typeof portalRaw.tokenHint !== 'string' || !TOKEN_HINT_RE.test(portalRaw.tokenHint)
    || typeof portalRaw.revision !== 'string' || !REVISION_RE.test(portalRaw.revision)
    || !Array.isArray(portalRaw.days) || !portalRaw.days.every(isCalendarDay)
    || !Array.isArray(portalRaw.frozenDays) || !portalRaw.frozenDays.every(day => day === null || isCalendarDay(day))) {
    throw new Error(message);
  }
  const hasValidCustomerName = portalRaw.hasValidCustomerName === undefined
    ? Boolean(portalRaw.customerName.trim()) && !TEXT_CONTROLS_RE.test(portalRaw.customerName)
    : portalRaw.hasValidCustomerName;
  if (typeof hasValidCustomerName !== 'boolean') {
    throw new Error(message);
  }
  const eventStatus = portalRaw.eventStatus as CustomerPortalEventStatus;
  if (portalRaw.effectiveCanEdit && (
    portalRaw.accessMode !== 'editable'
    || portalRaw.eventClosed
    || portalRaw.eventFinalized
    || cutoffLocked
    || writeLockReason !== null
    || ((eventStatus === 'active' || eventStatus === 'settling') && !allowRealtimeImport)
  )) {
    throw new Error(message);
  }
  const chatRooms = decodeAuthorizedChatRooms(portalRaw.chatRooms, portalRaw.eventClosed, hasValidCustomerName, message);

  const priorityMode = decodeEventPriorityMode(portalRaw.priorityMode);
  const fieldPolicy = portalRaw.fieldPolicy === undefined ? DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY : decodeFieldPolicy(portalRaw.fieldPolicy, message);
  const effective = resolveEffectivePortalPriorities(priorityMode, fieldPolicy.priority === 'hidden' ? [] : fieldPolicy.allowedPriorities);
  const allowedPriorities = portalRaw.allowedPriorities === undefined ? effective : decodePriorityList(portalRaw.allowedPriorities, message);
  if (allowedPriorities.some(tier => !effective.includes(tier))) throw new Error(message);
  const identity = portalRaw.identity === undefined ? undefined : decodeCustomerIdentity(portalRaw.identity, message);
  const recoveryPin = portalRaw.recoveryPin === undefined ? undefined : decodeRecoveryPinStatus(portalRaw.recoveryPin, message);
  const showProductQuickPresets = portalRaw.showProductQuickPresets === undefined ? true : portalRaw.showProductQuickPresets;
  if (typeof showProductQuickPresets !== 'boolean') throw new Error(message);
  const productQuickPresets = portalRaw.productQuickPresets === undefined
    ? []
    : decodeProductQuickPresetsList(portalRaw.productQuickPresets, message);
  if (!showProductQuickPresets && productQuickPresets.length > 0) throw new Error(message);
  const portal: CustomerPortalInfo = {
    priorityMode, allowedPriorities, fieldPolicy,
    supportsBoothPriority: portalRaw.allowedPriorities !== undefined,
    ...(portalRaw.chatImagesSupported === undefined ? {} : { chatImagesSupported: portalRaw.chatImagesSupported }),
    ...(identity === undefined ? {} : { identity }),
    ...(recoveryPin === undefined ? {} : { recoveryPin }),
    notice: decodeActiveNotice(portalRaw.notice, message),
    allowRealtimeImport,
    cutoffLocked,
    showProductQuickPresets,
    productQuickPresets,
    writeLockReason: writeLockReason as CustomerPortalLockReason | null,
    hasValidCustomerName,
    chatRooms,
    linkId: portalRaw.linkId,
    ...(portalRaw.showEventName === undefined ? {} : { showEventName }),
    eventName: showEventName ? portalRaw.eventName : '',
    eventStatus,
    eventClosed: portalRaw.eventClosed,
    eventFinalized: portalRaw.eventFinalized,
    customerName: portalRaw.customerName,
    accessMode: portalRaw.accessMode as CustomerPortalAccessMode,
    effectiveCanEdit: portalRaw.effectiveCanEdit,
    expiresAt: portalRaw.expiresAt as string | null,
    tokenHint: portalRaw.tokenHint,
    revision: portalRaw.revision,
    days: [...portalRaw.days],
    frozenDays: [...(portalRaw.frozenDays as (string | null)[])],
  };

  if (!Array.isArray(root.tasks)) throw new Error(message);
  const seenTasks = new Set<string>();
  const tasks: CustomerPortalTask[] = root.tasks.map(entry => {
    const task = asRecord(entry, message);
    if (!isUuid(task.taskId) || seenTasks.has(task.taskId)
      || typeof task.taskVersion !== 'string' || !POSITIVE_VERSION_RE.test(task.taskVersion)
      || !isUuid(task.requestId)
      || typeof task.eventBoothId !== 'string'
      || typeof task.eventMapId !== 'string'
      || typeof task.boothIsMapped !== 'boolean'
      || (task.eventDay !== null && !isCalendarDay(task.eventDay))
      || typeof task.venueName !== 'string'
      || typeof task.hallName !== 'string'
      || typeof task.boothCode !== 'string'
      || (task.boothName !== null && typeof task.boothName !== 'string')
      || typeof task.itemName !== 'string' || !task.itemName.trim()
      || !isSnapshotQuantity(task.quantityRequested)
      || typeof task.unitLabel !== 'string'
      || !isNullableMinor(task.referenceUnitPriceMinor)
      || !isNullableMinor(task.maxUnitPriceMinor)
      || !isDemandPriority(task.priority)
      || (task.note !== null && typeof task.note !== 'string')
      || !Array.isArray(task.externalImages)
      || !EXECUTION_STATUSES.has(task.executionStatus as CustomerPortalTask['executionStatus'])
      || !RESULT_STATUSES.has(task.resultStatus as CustomerPortalTask['resultStatus'])
      || (task.provisional !== null && !PROVISIONAL_RESULTS.has(task.provisional as NonNullable<CustomerPortalTask['provisional']>))
      || typeof task.pendingAllocation !== 'boolean'
      || typeof task.settlementFrozen !== 'boolean'
      || typeof task.settlementLocationLocked !== 'boolean'
      || typeof task.locked !== 'boolean'
      || (task.priorityLocked !== undefined && typeof task.priorityLocked !== 'boolean')
      || (task.lockReason !== null && !LOCK_REASONS.has(task.lockReason as CustomerPortalLockReason))) {
      throw new Error(message);
    }
    if (task.locked !== (task.lockReason !== null)) {
      throw new Error(message);
    }
    if (task.sourceType !== undefined && !SOURCE_TYPES.has(task.sourceType as CustomerPortalSourceType)) {
      throw new Error(message);
    }
    if (task.externalOrderId !== undefined && task.externalOrderId !== null && typeof task.externalOrderId !== 'string') {
      throw new Error(message);
    }
    if (task.externalItemId !== undefined && task.externalItemId !== null && typeof task.externalItemId !== 'string') {
      throw new Error(message);
    }
    seenTasks.add(task.taskId);

    const joinedBoothIds = decodePairTuple(task.joinedBoothIds, message);
    const joinedBoothCodes = decodePairTuple(task.joinedBoothCodes, message);
    const boothInfoUrl = decodeNullableBoothInfoUrl(task.boothInfoUrl, message);

    const demandImages = task.demandImages === undefined ? [] : validateDemandImageList(task.demandImages, message);
    const externalImages: CustomerPortalExternalImage[] = [];
    for (const imageEntry of task.externalImages) {
      const image = asRecord(imageEntry, message);
      if (typeof image.url !== 'string' || (image.source !== 'request' && image.source !== 'booth')) {
        throw new Error(message);
      }
      if (isSafeHttpsImageUrl(image.url)) {
        externalImages.push({ url: image.url, source: image.source });
      }
    }

    let purchase: CustomerPortalPurchase | null = null;
    if (task.purchase !== null) {
      const rawPurchase = asRecord(task.purchase, message);
      if (!isPurchaseQuantity(rawPurchase.quantity)
        || !isNullableMinor(rawPurchase.unitPriceMinor)
        || !isNullableMinor(rawPurchase.amountMinor)
        || !PURCHASE_RESULTS.has(rawPurchase.resultStatus as CustomerPortalPurchase['resultStatus'])
        || !isTimestamp(rawPurchase.recordedAt)) {
        throw new Error(message);
      }
      purchase = {
        quantity: rawPurchase.quantity,
        unitPriceMinor: rawPurchase.unitPriceMinor,
        amountMinor: rawPurchase.amountMinor,
        resultStatus: rawPurchase.resultStatus as CustomerPortalPurchase['resultStatus'],
        recordedAt: rawPurchase.recordedAt,
      };
    }

    return {
      taskId: task.taskId,
      taskVersion: task.taskVersion,
      requestId: task.requestId,
      ...(task.sourceType !== undefined ? { sourceType: task.sourceType as CustomerPortalSourceType } : {}),
      ...(task.externalOrderId !== undefined ? { externalOrderId: task.externalOrderId as string | null } : {}),
      ...(task.externalItemId !== undefined ? { externalItemId: task.externalItemId as string | null } : {}),
      eventBoothId: task.eventBoothId,
      eventMapId: task.eventMapId,
      boothIsMapped: task.boothIsMapped,
      eventDay: task.eventDay as string | null,
      venueName: task.venueName,
      hallName: task.hallName,
      boothCode: task.boothCode,
      ...(joinedBoothIds ? { joinedBoothIds } : {}),
      ...(joinedBoothCodes ? { joinedBoothCodes } : {}),
      boothName: task.boothName as string | null,
      boothInfoUrl,
      itemName: task.itemName,
      quantityRequested: task.quantityRequested,
      unitLabel: task.unitLabel,
      referenceUnitPriceMinor: task.referenceUnitPriceMinor,
      maxUnitPriceMinor: task.maxUnitPriceMinor,
      priority: task.priority as DemandPriority,
      note: task.note as string | null,
      demandImages,
      externalImages,
      executionStatus: task.executionStatus as CustomerPortalTask['executionStatus'],
      resultStatus: task.resultStatus as CustomerPortalTask['resultStatus'],
      provisional: task.provisional as CustomerPortalTask['provisional'],
      purchase,
      pendingAllocation: task.pendingAllocation,
      settlementFrozen: task.settlementFrozen,
      settlementLocationLocked: task.settlementLocationLocked,
      locked: task.locked,
      priorityLocked: task.priorityLocked ?? task.locked,
      lockReason: task.lockReason as CustomerPortalLockReason | null,
    };
  });

  if ((!portal.effectiveCanEdit || !portal.fieldPolicy.allowAdd) && root.catalog !== null) {
    throw new Error(message);
  }
  const catalog = root.catalog === null ? null : decodePortalCatalog(root.catalog, message);

  return { portal, tasks, catalog };
}

function normalizeTokenForRpc(token: string): string {
  if (typeof token !== 'string' || !ANY_CASE_HEX_TOKEN_RE.test(token)) {
    throw new CustomerPortalAccessError(INVALID_PORTAL_ACCESS_MESSAGE);
  }
  return token.toLowerCase();
}

function deriveDeterministicTaskId(operationId: string, index: number): string {
  const input = `sokubuy.customer-portal.task.v1:${operationId.toLowerCase()}:${index}`;
  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  const bytes = new Uint8Array(16);
  for (let lane = 0; lane < 4; lane++) {
    let hash = (seeds[lane] ^ ((index + 1) * 0x45d9f3b)) >>> 0;
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i) + ((lane + 1) * 31);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x7feb352d) >>> 0;
    hash ^= hash >>> 15;
    hash = Math.imul(hash, 0x846ca68b) >>> 0;
    hash ^= hash >>> 16;
    const offset = lane * 4;
    bytes[offset] = (hash >>> 24) & 0xff;
    bytes[offset + 1] = (hash >>> 16) & 0xff;
    bytes[offset + 2] = (hash >>> 8) & 0xff;
    bytes[offset + 3] = hash & 0xff;
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function validateItemName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || [...value].length > 300 || TEXT_CONTROLS_RE.test(value)) {
    throw new Error('请填写 1–300 个字符的商品名称，且不要包含控制字符。');
  }
  return value;
}

function validateNote(value: unknown): string {
  if (typeof value !== 'string' || [...value].length > 2000 || NOTE_CONTROLS_RE.test(value)) {
    throw new Error('备注最多 2000 个字符，且不能包含无效控制字符。');
  }
  return value;
}

function mapAnonPortalError(
  error: { code?: string; message?: string },
  context: { operation: 'snapshot' | 'add' | 'edit' | 'remove' | 'chat_list' | 'chat_send' | 'fill_booth'; joinedBooth?: boolean },
): never {
  const serverMessage = error.message?.trim();
  if (serverMessage === 'This share link is cutoff locked.') {
    throw new CustomerPortalLockedError('主办团队已开启截单锁定，当前暂不可新增、修改或撤回需求。');
  }
  if (serverMessage === 'Realtime import is disabled while the event is active.') {
    throw new CustomerPortalLockedError('活动进行中已暂停即时直通改单，当前暂不可修改需求。');
  }
  if (serverMessage === 'A customer display name is required before sending chat messages.') {
    throw new CustomerPortalLockedError('请先联系主办团队完善客户名称后，再在现场聊天室发言。');
  }
  if (error.code === '42501') {
    if (serverMessage === READ_ONLY_SERVER_MESSAGE) {
      throw new CustomerPortalReadOnlyError();
    }
    if (serverMessage === 'This chat room is unavailable.') {
      throw new CustomerPortalAccessError('当前聊天室未授权查看或已不可用，请刷新页面核对。');
    }
    if (
      context.operation === 'chat_send'
      && serverMessage
      && (serverMessage === 'Chat write access is unavailable for this room.' || /read-only|write/i.test(serverMessage))
    ) {
      throw new CustomerPortalReadOnlyError('当前聊天室未开放发言或已调整为仅查看，请刷新页面核对。');
    }
    throw new CustomerPortalAccessError(INVALID_PORTAL_ACCESS_MESSAGE);
  }
  if (isConflictCode(error.code)) {
    if (context.operation === 'add' || context.operation === 'fill_booth') {
      throw new CustomerPortalConflictError('所选摊位当前不可用或活动地图刚刚更新，请刷新页面后重试。');
    }
    throw new CustomerPortalConflictError();
  }
  if (error.code === '23514') {
    if (/^Portal demand image (draft|hourly upload|total) quota exceeded\.$/.test(serverMessage ?? '')) {
      throw new CustomerPortalQuotaError();
    }
    if (serverMessage === 'Adding new demands is disabled for this share link.') {
      throw new CustomerPortalPolicyError('当前分享链接未开放新增需求，请刷新页面核对最新权限。');
    }
    if (serverMessage === 'Removing demands is disabled for this share link.') {
      throw new CustomerPortalPolicyError('当前分享链接未开放撤回需求，请刷新页面核对最新权限。');
    }
    if (serverMessage === 'Catalog image upload is disabled for this share link.') {
      throw new CustomerPortalPolicyError('当前分享链接未开放补空品书图，请刷新页面核对最新权限。');
    }
    if (serverMessage === 'This booth already has catalog images.') {
      throw new CustomerPortalConflictError('此摊位已有品书图，不重复追加。');
    }
    for (const key of FIELD_KEYS) {
      if (serverMessage === `Field "${key}" is disabled for this share link.`) {
        throw new CustomerPortalPolicyError(`当前分享链接已关闭「${FIELD_LABELS[key]}」填写，请刷新页面后重试。`);
      }
    }
    if (context.operation === 'chat_send') {
      throw new CustomerPortalLockedError('活动已结束或当前聊天室暂不可发言，请刷新页面核对最新状态。');
    }
    if (context.operation === 'fill_booth') {
      throw new CustomerPortalLockedError('活动或该活动日当前无法补录摊位资料，请刷新页面核对最新状态。');
    }
    if (context.operation === 'add') {
      throw new CustomerPortalLockedError('活动或该活动日当前无法新增需求，请刷新页面核对最新状态。');
    }
    throw new CustomerPortalLockedError();
  }
  if (error.code === '23503' && (serverMessage === 'This demand image is unavailable or expired.' || serverMessage === 'This chat image is unavailable or expired.')) {
    throw new Error('部分附图已失效或已移除，请重新上传后再提交。');
  }
  if (error.code === '22023' && serverMessage === 'Up to ten product images are allowed per task.') {
    throw new Error('该商品已有较多图片，单条需求最多保留 10 张商品图。');
  }
  if (error.code === '23P01') {
    throw new CustomerPortalOverlapError(
      context.joinedBooth
        ? '两个半摊中已有独立需求，请核对摊位后再提交合摊。'
        : '这个半摊已有合摊需求，请选择合摊编号。',
    );
  }
  if (error.code && ['22023', '22P02', '22003'].includes(error.code)) {
    if (serverMessage === 'Selected priority tier is disabled for this share link.') {
      throw new CustomerPortalPolicyError('所选优先级未开放，请刷新后重新选择。');
    }
    if (error.code === '22023') {
      for (const key of FIELD_KEYS) {
        if (serverMessage === `Field "${key}" is required for this share link.`) {
          throw new CustomerPortalPolicyError(`请填写必填项「${FIELD_LABELS[key]}」。`);
        }
      }
    }
    if (context.operation === 'chat_send') {
      throw new Error('请输入 1–2000 个字符的有效消息内容，且不要包含无效控制字符。');
    }
    throw new Error('请核对摊位、商品名称、数量、价格或备注后再提交。');
  }
  if (error.code === '23505') {
    throw new Error('此操作编号已提交过其他内容，请刷新页面后重试。');
  }
  throw new Error(
    context.operation === 'snapshot'
      ? '暂时无法读取客户清单，请稍后刷新重试。'
      : context.operation === 'chat_list'
        ? '暂时无法同步现场聊天记录，请稍后重试。'
        : context.operation === 'chat_send'
          ? '消息发送结果尚未确认，可保留当前内容稍后重试。'
          : '暂时无法确认提交结果，可保留当前输入稍后重试。',
  );
}

function mapManagerPortalError(
  error: { code?: string; message?: string },
  operation: 'list' | 'create' | 'update' | 'revoke',
): never {
  if (error.code === '42501') {
    throw new CustomerPortalAccessError('当前账号无权管理本活动的客户分享链接。');
  }
  if (isConflictCode(error.code)) {
    throw new CustomerPortalConflictError(
      operation === 'create'
        ? '分享链接状态已变更，请刷新后重试。'
        : '分享链接状态刚刚被其他页面更新，请刷新后重试。',
    );
  }
  if (error.code === '23514') {
    throw new CustomerPortalLockedError('该分享链接已撤销，无法继续修改。');
  }
  if (error.code === '23505') {
    if (operation === 'create' && error.message?.trim() === DUPLICATE_CUSTOMER_NAME_SERVER_MESSAGE) {
      throw new Error('已存在同名客户，请从现有客户列表中选择。');
    }
    throw new Error(
      operation === 'create'
        ? '该客户已有生效中的分享链接，或此操作编号已使用，请刷新后核对或选择轮换链接。'
        : '此操作编号已保存过其他内容，请刷新后核对。',
    );
  }
  if (error.code === '22023' && error.message?.trim() === 'Temporary field additions cannot use share links.') {
    throw new Error('现场临时追加记录不支持生成或修改客户分享链接。');
  }
  if (error.code && ['22023', '22P02', '22003'].includes(error.code)) {
    throw new Error('请核对客户信息、权限模式及有效期设置（有效期须晚于当前时间）。');
  }
  throw new Error(
    operation === 'list'
      ? '暂时无法读取客户分享链接，请刷新重试。'
      : '暂时无法确认分享链接操作结果，请稍后重试。',
  );
}

/** Validates canonical 64-character lowercase hexadecimal customer portal tokens. */
export function isValidCustomerPortalToken(value: string): boolean {
  return typeof value === 'string' && LOWER_HEX_TOKEN_RE.test(value);
}

/** Extracts and lowercases a 64-hex token from an exact `#portal=<token>` hash. */
export function parseCustomerPortalHash(hash: string): string | null {
  if (typeof hash !== 'string') return null;
  const match = PORTAL_HASH_RE.exec(hash);
  return match ? match[1].toLowerCase() : null;
}

/** Formats a validated 64-hex token into the canonical `#portal=<token>` fragment. */
export function formatCustomerPortalHash(token: string): string {
  if (typeof token !== 'string' || !ANY_CASE_HEX_TOKEN_RE.test(token)) {
    throw new Error('分享链接令牌格式无效。');
  }
  return `#portal=${token.toLowerCase()}`;
}

/** Builds a safe absolute share URL for a customer portal token without leaking into query params. */
export function buildCustomerPortalUrl(origin: string, pathname: string, token: string): string {
  if (typeof origin !== 'string' || !origin || TEXT_CONTROLS_RE.test(origin) || /[\s\\]/u.test(origin)) {
    throw new Error('分享链接域名格式无效。');
  }
  if (typeof pathname !== 'string' || PATHNAME_INVALID_RE.test(pathname) || pathname.startsWith('//')) {
    throw new Error('分享链接路径格式无效。');
  }
  let base: URL;
  try {
    base = new URL(origin);
  } catch {
    throw new Error('分享链接域名格式无效。');
  }
  if ((base.protocol !== 'https:' && base.protocol !== 'http:')
    || !base.hostname || base.origin === 'null'
    || base.username || base.password
    || base.search || base.hash || base.pathname !== '/') {
    throw new Error('分享链接域名格式无效。');
  }
  const hash = formatCustomerPortalHash(token);
  const url = new URL(base.origin);
  url.pathname = pathname ? (pathname.startsWith('/') ? pathname : `/${pathname}`) : '/';
  url.hash = hash;
  if (url.origin !== base.origin) {
    throw new Error('分享链接域名格式无效。');
  }
  return url.toString();
}

/** Adapts a customer portal task into a ManagedTask compatible with TaskManagementGroups (hideCustomerRows=true). */
export function portalTaskToManagedTask(task: CustomerPortalTask, customerName: string): ManagedTask {
  const productImages: FieldDemandImage[] = [];
  const catalogImages: FieldDemandImage[] = [];
  for (const image of task.externalImages) {
    if (image.source === 'request') productImages.push({ url: image.url, alt: '' });
    else catalogImages.push({ url: image.url, alt: '' });
  }

  const row: CloudDemandTask = {
    taskId: task.taskId,
    taskVersion: task.taskVersion,
    requestId: task.requestId,
    ...(task.sourceType !== undefined ? { sourceType: task.sourceType } : {}),
    ...(task.externalOrderId !== undefined ? { externalOrderId: task.externalOrderId } : {}),
    ...(task.externalItemId !== undefined ? { externalItemId: task.externalItemId } : {}),
    eventBoothId: task.eventBoothId,
    ...(task.joinedBoothIds ? { joinedBoothBId: task.joinedBoothIds[1] } : {}),
    eventMapId: task.eventMapId,
    boothIsMapped: task.boothIsMapped,
    eventDay: task.eventDay,
    venueName: task.venueName,
    hallName: task.hallName,
    boothCode: task.boothCode,
    ...(task.joinedBoothIds ? { joinedBoothIds: [task.joinedBoothIds[0], task.joinedBoothIds[1]] as [string, string] } : {}),
    ...(task.joinedBoothCodes ? { joinedBoothCodes: [task.joinedBoothCodes[0], task.joinedBoothCodes[1]] as [string, string] } : {}),
    boothName: task.boothName,
    boothInfoUrl: task.boothInfoUrl,
    boothURL: null,
    customerRef: 'customer-portal',
    customerName,
    itemName: task.itemName,
    quantityRequested: task.quantityRequested,
    unitLabel: task.unitLabel,
    referenceUnitPriceMinor: task.referenceUnitPriceMinor,
    maxUnitPriceMinor: task.maxUnitPriceMinor,
    priority: task.priority,
    note: task.note,
    boothCustomerNote: null,
    productImages,
    catalogImages,
    executionStatus: task.executionStatus,
    resultStatus: task.resultStatus,
  };

  const state: FieldTaskState = {
    taskId: task.taskId,
    version: task.taskVersion,
    settlementFrozen: task.settlementFrozen,
    settlementLocationLocked: task.settlementLocationLocked,
    executionStatus: task.executionStatus,
    resultStatus: task.resultStatus,
    provisional: task.provisional,
    purchase: task.purchase
      ? {
          id: `portal:${task.taskId}`,
          quantity: task.purchase.quantity,
          unitPriceMinor: task.purchase.unitPriceMinor,
          amountMinor: task.purchase.amountMinor,
          note: '',
          resultStatus: task.purchase.resultStatus,
          recordedBy: '',
          recordedAt: task.purchase.recordedAt,
        }
      : null,
  };

  return { row, state };
}

/** Adapts an editable portal catalog into a TaskEntryCatalog without exposing team customer lists. */
export function portalCatalogToTaskEntryCatalog(catalog: CustomerPortalCatalog | null): TaskEntryCatalog | undefined {
  if (!catalog) return undefined;
  return {
    days: [...catalog.days],
    canAdd: catalog.canAdd,
    customers: [],
    halls: catalog.halls.map((hall): TaskEntryHall => ({
      id: hall.id,
      day: hall.day,
      name: hall.name,
      venueName: hall.venueName,
      mapId: hall.mapId,
      ...(hall.numbering ? { numbering: { ...hall.numbering } } : {}),
      canAdd: hall.canAdd,
      booths: hall.booths.map((booth): TaskEntryBooth => ({
        id: booth.id,
        code: booth.code,
        prefix: booth.prefix,
        number: booth.number,
        suffix: booth.suffix,
        ...(booth.cellId !== undefined ? { cellId: booth.cellId } : {}),
        ...(booth.hasIndependentTasks !== undefined ? { hasIndependentTasks: booth.hasIndependentTasks } : {}),
        ...(booth.boothName !== undefined ? { boothName: booth.boothName } : {}),
        ...(booth.boothInfoUrl !== undefined ? { boothInfoUrl: booth.boothInfoUrl } : {}),
        ...(booth.existingProducts !== undefined ? { existingProducts: booth.existingProducts.map(item => ({ ...item })) } : {}),
        ...(booth.joinedBooth
          ? {
              joinedBooth: {
                id: booth.joinedBooth.id,
                code: booth.joinedBooth.code,
                boothIds: [booth.joinedBooth.boothIds[0], booth.joinedBooth.boothIds[1]],
                boothCodes: [booth.joinedBooth.boothCodes[0], booth.joinedBooth.boothCodes[1]],
                hasTasks: booth.joinedBooth.hasTasks,
                ...(booth.joinedBooth.boothName !== undefined ? { boothName: booth.joinedBooth.boothName } : {}),
                ...(booth.joinedBooth.boothInfoUrl !== undefined ? { boothInfoUrl: booth.joinedBooth.boothInfoUrl } : {}),
                ...(booth.joinedBooth.existingProducts !== undefined ? { existingProducts: booth.joinedBooth.existingProducts.map(item => ({ ...item })) } : {}),
              } satisfies TaskEntryJoinedBooth,
            }
          : {}),
      })),
    })),
  };
}

export function portalLockReasonLabel(reason: CustomerPortalLockReason | null): string {
  return reason ? LOCK_REASON_LABELS[reason] : '';
}

export function portalEventKindLabel(kind: CustomerPortalAuditEvent['eventKind']): string {
  return EVENT_KIND_LABELS[kind];
}

export function formatPortalChatRoomDateLabel(eventDay: string | null, days: readonly string[]): string {
  if (!eventDay || !isCalendarDay(eventDay)) return '';
  const mmdd = `${eventDay.slice(5, 7)}/${eventDay.slice(8, 10)}`;
  const index = days.indexOf(eventDay);
  return index >= 0 ? `第 ${index + 1} 天 · ${mmdd}` : mmdd;
}

export function formatPortalChatRoomDisplay(
  room: Pick<CustomerPortalAuthorizedChatRoom, 'kind' | 'eventDay' | 'label' | 'permission'>,
  days: readonly string[],
): { dateLabel: string; heading: string; ariaLabel: string } {
  const dateLabel = formatPortalChatRoomDateLabel(room.eventDay, days);
  const heading = dateLabel && !room.label.includes(dateLabel)
    ? `${room.label}（${dateLabel}）`
    : room.label;
  const permLabel = room.permission === 'write' ? '可发言' : '仅查看';
  const ariaLabel = [room.label, dateLabel, permLabel].filter(Boolean).join(' · ');
  return { dateLabel, heading, ariaLabel };
}

export function summarizePortalTasks(tasks: readonly CustomerPortalTask[]): CustomerPortalTaskSummary {
  let purchased = 0;
  let partial = 0;
  let unavailable = 0;
  let cancelled = 0;
  let pendingAllocation = 0;
  let pending = 0;
  let lockedCount = 0;
  let planned = 0n;
  let plannedUnknown = 0;
  let actual = 0n;
  let actualKnown = 0;
  let actualUnknown = 0;
  const booths = new Set<string>();
  const halls = new Set<string>();

  for (const task of tasks) {
    const status = task.purchase?.resultStatus ?? task.provisional ?? task.resultStatus;
    if (status === 'purchased') purchased += 1;
    else if (status === 'partial') partial += 1;
    else if (status === 'unavailable') unavailable += 1;
    else if (status === 'cancelled') cancelled += 1;
    else if (task.pendingAllocation) pendingAllocation += 1;
    else pending += 1;

    if (task.locked) lockedCount += 1;
    booths.add(JSON.stringify([task.eventDay ?? null, task.eventBoothId || task.taskId]));
    if (task.venueName || task.hallName) halls.add(JSON.stringify([task.venueName, task.hallName]));

    if (task.referenceUnitPriceMinor == null) {
      plannedUnknown += 1;
    } else {
      planned += BigInt(task.referenceUnitPriceMinor) * BigInt(task.quantityRequested);
    }

    if (task.purchase) {
      if (task.purchase.amountMinor == null) {
        actualUnknown += 1;
      } else {
        actual += BigInt(task.purchase.amountMinor);
        actualKnown += 1;
      }
    }
  }

  const total = tasks.length;
  return {
    total,
    recorded: purchased + partial + unavailable + cancelled,
    purchased,
    partial,
    unavailable,
    cancelled,
    pendingAllocation,
    pending,
    boothCount: booths.size,
    hallCount: halls.size,
    lockedCount,
    editableCount: total - lockedCount,
    plannedMinor: plannedUnknown > 0 && plannedUnknown === total ? null : planned,
    plannedUnknown,
    actualMinor: actualUnknown > 0 && actualKnown === 0 ? null : actual,
    actualUnknown,
  };
}

/**
 * Lazily constructs an anonymous-only Supabase client that never persists, reads, or attaches
 * any staff authentication session when opening `#portal=<token>` in a shared browser.
 */
export function getCustomerPortalAnonClient(override?: SupabaseClient): SupabaseClient | null {
  if (override) return override;
  if (portalCloudConfig.status !== 'configured') return null;
  anonClient ??= createClient(portalCloudConfig.url, portalCloudConfig.publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return anonClient;
}

function validateManagerScope(scope: TaskManagementScope): void {
  if (!isUuid(scope.teamId) || !isUuid(scope.eventId) || !isUuid(scope.userId)) {
    throw new Error('团队、活动或账号编号无效。');
  }
}

export async function uploadCustomerPortalNoticeImage(scope: TaskManagementScope, file: File, signal: AbortSignal): Promise<string> {
  validateManagerScope(scope);
  const prepared = await prepareUploadImage(file, { profile: 'product', maxBytes: CUSTOMER_PORTAL_NOTICE_IMAGE_MAX_BYTES }, signal);
  const extension = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' } as Record<string, string>)[prepared.type];
  if (!extension) throw new Error('请选择 JPEG、PNG、WebP 或 GIF 图片。');
  const path = `${scope.teamId}/${scope.eventId}/${scope.userId}/${operationId()}.${extension}`.toLowerCase();
  let dispatched = false;
  try {
    return await withFieldRequestDeadline(signal, async deadline => {
      const bearer = await mapRequestBearer(scope.client, scope.userId, deadline);
      dispatched = true;
      try {
        await uploadManagedMedia(scope.client, CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET, path, prepared, deadline, { headers: { Authorization: bearer } });
      } catch (cause) {
        deadline.throwIfAborted();
        throw new Error('告知附图上传失败，请重试。', { cause });
      }
      await mapRequestBearer(scope.client, scope.userId, deadline);
      return path;
    }, 60_000);
  } catch (cause) {
    // Storage may have accepted the bytes before the connection or session was lost.
    if (dispatched) void deleteCustomerPortalNoticeImages(scope, [path]);
    throw cause;
  }
}

export function createCustomerPortalNoticeImageDraft(discard: (paths: string[]) => void) {
  const pending = new Set<string>();
  return {
    add(path: string) { pending.add(path); },
    commit(paths: readonly string[] = []) {
      for (const path of paths) pending.delete(path);
    },
    retain(paths: readonly string[] = []) {
      const discarded = [...pending].filter(path => !paths.includes(path));
      for (const path of discarded) pending.delete(path);
      if (discarded.length) discard(discarded);
    },
  };
}

export async function deleteCustomerPortalNoticeImages(scope: TaskManagementScope, paths: readonly string[]): Promise<void> {
  try {
    validateManagerScope(scope);
    const ownPrefix = `${scope.teamId}/${scope.eventId}/${scope.userId}/`.toLowerCase();
    const unique = [...new Set(paths.filter(path => typeof path === 'string' && noticeImagePath.test(path) && path.startsWith(ownPrefix)))];
    if (!unique.length) return;
    const bearer = await mapRequestBearer(scope.client, scope.userId);
    await discardManagedDraftMedia(scope.client, CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET, unique, bearer);
  } catch {
    // Draft cleanup is best effort. Storage refuses to remove images referenced by saved notices.
  }
}

export function resolveCustomerPortalNoticeImageUrl(client: SupabaseClient | null, path: string): string | null {
  if (typeof path !== 'string' || !noticeImagePath.test(path)) return null;
  const publicPath = `/storage/v1/object/public/${CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET}/${path}`;
  const configuredUrl = portalCloudConfig.status === 'configured' ? portalCloudConfig.url : null;
  const url = client ? client.storage.from(CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET).getPublicUrl(path).data.publicUrl
    : configuredUrl && configuredUrl + publicPath;
  if (isSafeHttpsImageUrl(url)) return url;
  // The SDK builds the public URL from its configured Storage endpoint.
  if (url && client && /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(url)) {
    try {
      const localOrigin = new URL(url).origin;
      if (url === localOrigin + publicPath && localOrigin === new URL(client['supabaseUrl']).origin) return url;
    } catch {
      return null;
    }
  }
  return null;
}

export async function loadCustomerPortalLinks(
  scope: TaskManagementScope,
  signal: AbortSignal,
): Promise<CustomerPortalLinksResponse> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  const { client, teamId, eventId, userId } = scope;
  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('list_customer_portal_links', {
      p_team_id: teamId,
      p_event_id: eventId,
    }).setHeader('Authorization', bearer).abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapManagerPortalError(error, 'list');
    return decodeLinksResponse(data, eventId);
  });
}

export async function createCustomerPortalLink(
  scope: TaskManagementScope,
  input: CustomerPortalCreateLinkInput,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalCreateLinkResult> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  if (!isUuid(operationId)) throw new Error('操作编号无效，请重试。');
  if (!ACCESS_MODES.has(input.accessMode)) throw new Error('请选择有效的分享链接权限模式。');

  const customerId = input.customerId ?? null;
  const customerName = input.customerName ?? null;
  if (customerId !== null && !isUuid(customerId)) throw new Error('客户编号无效。');
  if (customerName !== null && (typeof customerName !== 'string' || !customerName.trim() || [...customerName].length > 200 || TEXT_CONTROLS_RE.test(customerName))) {
    throw new Error('请填写 1–200 个字符的客户名称，且不要包含控制字符。');
  }
  if (customerId === null && customerName === null) {
    throw new Error('请选择已有客户或输入新客户名称。');
  }
  const expiresAt = input.expiresAt ?? null;
  if (expiresAt !== null && !isTimestamp(expiresAt)) {
    throw new Error('请填写有效的链接过期时间。');
  }
  const expectedLinkId = input.expectedLinkId ?? null;
  const expectedRevision = input.expectedRevision ?? null;
  if (expectedLinkId !== null && !isUuid(expectedLinkId)) {
    throw new Error('待轮换的分享链接编号无效，请刷新后重试。');
  }
  if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) {
    throw new Error('待轮换的分享链接版本号无效，请刷新后重试。');
  }
  const params = {
    p_team_id: scope.teamId,
    p_event_id: scope.eventId,
    p_operation_id: operationId,
    p_customer_id: customerId,
    p_customer_name: customerName,
    p_access_mode: input.accessMode,
    p_expires_at: expiresAt,
    p_rotate: Boolean(input.rotate),
    ...(input.policyMode == null ? {} : { p_policy_mode: input.policyMode }),
    ...(input.noticeMode == null ? {} : { p_notice_mode: input.noticeMode }),
    ...linkChatControlParams(input),
    p_expected_link_id: expectedLinkId,
    p_expected_revision: expectedRevision,
    ...(input.fieldPolicyOverride == null ? {} : { p_field_policy_override: decodeFieldPolicy(input.fieldPolicyOverride, '字段策略无效。') }),
    ...(input.noticeOverride == null ? {} : { p_notice_override: noticeInput(input.noticeOverride, '公告内容无效。') }),
    ...(input.showProductQuickPresets == null ? {} : { p_show_product_quick_presets: input.showProductQuickPresets }),
  };
  const { client, userId } = scope;

  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('create_customer_portal_link', params)
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapManagerPortalError(error, 'create');

    const message = '分享链接生成结果无法核对，请刷新列表确认。';
    const row = asRecord(data, message);
    if (typeof row.duplicate !== 'boolean') throw new Error(message);
    const link = decodeLinkSummary(row.link, message);
    if (customerId !== null && link.customerId !== customerId) throw new Error(message);
    if (row.duplicate) {
      if (row.token !== null) throw new Error(message);
      return { link, token: null, duplicate: true };
    }
    if (typeof row.token !== 'string' || !isValidCustomerPortalToken(row.token)
      || row.token.slice(-4) !== link.tokenHint || (link.token !== null && link.token !== row.token)) {
      throw new Error(message);
    }
    return { link, token: row.token, duplicate: false };
  });
}

function chatPermissionInput(grants: CustomerPortalSetChatPermissionsInput['permissions']) {
  if (!Array.isArray(grants) || grants.length > 200) throw new Error('聊天室授权参数无效，请刷新后重试。');
  const seen = new Set<string>();
  return Array.from(grants, entry => {
    if (!entry || Object.keys(entry).length !== 2 || !isUuid(entry.roomId)
      || seen.has(entry.roomId.toLowerCase()) || !CHAT_PERMISSIONS.has(entry.permission)) {
      throw new Error('聊天室授权参数无效，请刷新后重试。');
    }
    seen.add(entry.roomId.toLowerCase());
    return { roomId: entry.roomId, permission: entry.permission };
  });
}

function linkChatControlParams(input: CustomerPortalCreateLinkInput | CustomerPortalUpdateLinkInput) {
  const { realtimeMode = 'keep', allowRealtimeImportOverride, cutoffLocked, chatPermissionsMode = 'keep', chatPermissions } = input;
  const modes = ['keep', 'inherit', 'custom'];
  if (!modes.includes(realtimeMode) || !modes.includes(chatPermissionsMode)
    || (realtimeMode === 'custom') !== (allowRealtimeImportOverride != null)
    || (allowRealtimeImportOverride != null && typeof allowRealtimeImportOverride !== 'boolean')
    || (chatPermissionsMode === 'custom') !== (chatPermissions != null)
    || (cutoffLocked != null && typeof cutoffLocked !== 'boolean')) throw new Error('请核对链接的即时直通、截单与聊天室授权设置。');
  return {
    ...(realtimeMode === 'keep' ? {} : { p_realtime_mode: realtimeMode }),
    ...(allowRealtimeImportOverride == null ? {} : { p_allow_realtime_import_override: allowRealtimeImportOverride }),
    ...(cutoffLocked == null ? {} : { p_cutoff_locked: cutoffLocked }),
    ...(chatPermissionsMode === 'keep' ? {} : { p_chat_permissions_mode: chatPermissionsMode }),
    ...(chatPermissions == null ? {} : { p_chat_permissions: chatPermissionInput(chatPermissions) }),
  };
}

function linkOverrideParams(input: CustomerPortalUpdateLinkInput): Record<string, unknown> {
  const { policyMode = 'keep', noticeMode = 'keep', fieldPolicyOverride, noticeOverride } = input;
  const modes = ['keep', 'inherit', 'custom'];
  if (!modes.includes(policyMode) || !modes.includes(noticeMode)
    || (policyMode === 'custom') !== (fieldPolicyOverride != null) || (noticeMode === 'custom') !== (noticeOverride != null)) {
    throw new Error('请核对链接覆盖模式与对应的字段策略或公告。');
  }
  if (policyMode === 'keep' && noticeMode === 'keep') return {};
  return {
    p_policy_mode: policyMode,
    p_field_policy_override: fieldPolicyOverride == null ? null : decodeFieldPolicy(fieldPolicyOverride, '字段策略无效。'),
    p_notice_mode: noticeMode,
    p_notice_override: noticeOverride == null ? null : noticeInput(noticeOverride, '公告内容无效。'),
  };
}

export async function updateCustomerPortalLink(
  scope: TaskManagementScope,
  input: CustomerPortalUpdateLinkInput,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalLinkSummary> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  if (!isUuid(operationId) || !isUuid(input.linkId)
    || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1
    || !ACCESS_MODES.has(input.accessMode)) {
    throw new Error('分享链接更新参数无效，请刷新后重试。');
  }
  const expiresAt = input.expiresAt ?? null;
  if (expiresAt !== null && !isTimestamp(expiresAt)) {
    throw new Error('请填写有效的链接过期时间。');
  }
  const params = {
    p_team_id: scope.teamId,
    p_event_id: scope.eventId,
    p_operation_id: operationId,
    ...linkOverrideParams(input),
    ...linkChatControlParams(input),
    p_link_id: input.linkId,
    p_expected_revision: input.expectedRevision,
    p_access_mode: input.accessMode,
    p_expires_at: expiresAt,
    ...(input.showProductQuickPresets == null ? {} : { p_show_product_quick_presets: input.showProductQuickPresets }),
  };
  const { client, userId } = scope;

  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('update_customer_portal_link', params)
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapManagerPortalError(error, 'update');

    const message = '分享链接更新结果无法核对，请刷新列表确认。';
    const row = asRecord(data, message);
    const link = decodeLinkSummary(row.link, message);
    if (link.linkId !== input.linkId) throw new Error(message);
    return link;
  });
}

export async function revokeCustomerPortalLink(
  scope: TaskManagementScope,
  input: CustomerPortalRevokeLinkInput,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalLinkSummary> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  if (!isUuid(operationId) || !isUuid(input.linkId)
    || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
    throw new Error('分享链接撤销参数无效，请刷新后重试。');
  }
  const params = {
    p_team_id: scope.teamId,
    p_event_id: scope.eventId,
    p_operation_id: operationId,
    p_link_id: input.linkId,
    p_expected_revision: input.expectedRevision,
  };
  const { client, userId } = scope;

  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('revoke_customer_portal_link', params)
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapManagerPortalError(error, 'revoke');

    const message = '分享链接撤销结果无法核对，请刷新列表确认。';
    const row = asRecord(data, message);
    const link = decodeLinkSummary(row.link, message);
    if (link.linkId !== input.linkId || link.status !== 'revoked') throw new Error(message);
    return link;
  });
}

export async function setCustomerPortalLinkControls(
  scope: TaskManagementScope,
  input: CustomerPortalSetLinkControlsInput,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalLinkSummary> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  const realtimeMode: CustomerPortalOverrideMode = input.realtimeMode ?? 'keep';
  const allowRealtimeImportOverride = input.allowRealtimeImportOverride ?? null;
  const cutoffLocked = input.cutoffLocked ?? null;
  if (
    !isUuid(operationId)
    || !isUuid(input.linkId)
    || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1
    || !['keep', 'inherit', 'custom'].includes(realtimeMode)
    || (realtimeMode === 'custom' ? typeof allowRealtimeImportOverride !== 'boolean' : allowRealtimeImportOverride !== null)
    || (cutoffLocked !== null && typeof cutoffLocked !== 'boolean')
  ) {
    throw new Error('分享链接控制参数无效，请刷新后重试。');
  }
  const params = {
    p_team_id: scope.teamId,
    p_event_id: scope.eventId,
    p_operation_id: operationId,
    p_link_id: input.linkId,
    p_expected_revision: input.expectedRevision,
    p_realtime_mode: realtimeMode,
    p_allow_realtime_import_override: allowRealtimeImportOverride,
    p_cutoff_locked: cutoffLocked,
  };
  const { client, userId } = scope;

  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('set_customer_portal_link_controls', params)
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapManagerPortalError(error, 'update');

    const message = '分享链接控制设置结果无法核对，请刷新列表确认。';
    const row = asRecord(data, message);
    const link = decodeLinkSummary(row.link, message);
    if (link.linkId !== input.linkId) throw new Error(message);
    return link;
  });
}

export async function setCustomerPortalChatPermissions(
  scope: TaskManagementScope,
  input: CustomerPortalSetChatPermissionsInput,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalLinkSummary> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  if (
    !isUuid(operationId)
    || !isUuid(input.linkId)
    || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1
    || !Array.isArray(input.permissions) || input.permissions.length > 50
  ) {
    throw new Error('聊天室授权参数无效，请刷新后重试。');
  }
  const permissions = chatPermissionInput(input.permissions);
  const params = {
    p_team_id: scope.teamId,
    p_event_id: scope.eventId,
    p_operation_id: operationId,
    p_link_id: input.linkId,
    p_expected_revision: input.expectedRevision,
    p_permissions: permissions,
  };
  const { client, userId } = scope;

  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('set_customer_portal_chat_permissions', params)
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapManagerPortalError(error, 'update');

    const message = '聊天室授权结果无法核对，请刷新列表确认。';
    const row = asRecord(data, message);
    const link = decodeLinkSummary(row.link, message);
    if (link.linkId !== input.linkId) throw new Error(message);
    return link;
  });
}

const PORTAL_CHAT_MESSAGE_KEYS = new Set([
  'id',
  'roomId',
  'sequence',
  'authorKind',
  'authorName',
  'isOwn',
  'kind',
  'body',
  'imageCount',
  'createdAt',
]);

function chatImageInRoom(path: unknown, roomId: string): path is string {
  return isCustomerPortalChatImagePath(path) && path.split('/')[3] === roomId.toLowerCase();
}

function chatMessageImages(value: unknown, roomId: string, message: string): string[] {
  if (!Array.isArray(value) || value.length > CUSTOMER_PORTAL_MAX_CHAT_IMAGES
    || !Array.from(value).every(path => chatImageInRoom(path, roomId)) || new Set(value).size !== value.length) throw new Error(message);
  return [...value];
}

function decodePortalChatMessage(value: unknown, expectedRoomId: string, message: string): CustomerPortalChatMessage {
  const row = asRecord(value, message);
  if (Object.keys(row).some(key => !PORTAL_CHAT_MESSAGE_KEYS.has(key) && !(key === 'images' && row.authorKind === 'customer_portal'))) {
    throw new Error(message);
  }
  if (
    !isUuid(row.id)
    || row.roomId !== expectedRoomId
    || typeof row.sequence !== 'string' || !POSITIVE_VERSION_RE.test(row.sequence)
    || (row.authorKind !== 'member' && row.authorKind !== 'customer_portal')
    || typeof row.authorName !== 'string'
    || typeof row.isOwn !== 'boolean'
    || (row.kind !== 'message' && row.kind !== 'rescue')
    || typeof row.body !== 'string'
    || !isNonNegativeSafeInt(row.imageCount)
    || !isTimestamp(row.createdAt)
  ) {
    throw new Error(message);
  }
  const images = row.images === undefined ? undefined : chatMessageImages(row.images, expectedRoomId, message);
  if (row.authorKind === 'customer_portal' && row.imageCount !== (images?.length ?? 0)) throw new Error(message);
  if (row.authorKind === 'member' && row.isOwn) throw new Error(message);
  return {
    id: row.id,
    roomId: row.roomId,
    sequence: row.sequence,
    authorKind: row.authorKind,
    authorName: row.authorName,
    isOwn: row.isOwn,
    kind: row.kind,
    body: row.body,
    imageCount: row.imageCount,
    ...(images === undefined ? {} : { images }),
    createdAt: row.createdAt,
  };
}

export async function loadCustomerPortalChatMessages(
  client: SupabaseClient,
  token: string,
  roomId: string,
  cursors: { after?: string; before?: string; includeImages?: boolean } = {},
  signal?: AbortSignal,
): Promise<CustomerPortalChatMessage[]> {
  signal?.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  if (!isUuid(roomId)) throw new Error('聊天室编号无效。');
  if (cursors.after !== undefined && cursors.before !== undefined) throw new Error('消息游标无效。');
  if (cursors.after !== undefined && !REVISION_RE.test(cursors.after)) throw new Error('消息游标无效。');
  if (cursors.before !== undefined && !POSITIVE_VERSION_RE.test(cursors.before)) throw new Error('消息游标无效。');

  const run = async (deadline?: AbortSignal) => {
    const request = client.rpc('customer_portal_list_chat_messages', {
      p_token: normalizedToken,
      p_room_id: roomId,
      p_after: cursors.after ?? null,
      p_before: cursors.before ?? null,
      ...(cursors.includeImages === true ? { p_include_images: true } : {}),
    });
    const { data, error } = await (deadline ? request.abortSignal(deadline) : request);
    deadline?.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'chat_list' });

    const invalidMessage = '聊天消息资料无法识别，请刷新重试。';
    if (!Array.isArray(data) || data.length > 50) throw new Error(invalidMessage);
    const messages = data.map(entry => decodePortalChatMessage(entry, roomId, invalidMessage));
    for (let i = 1; i < messages.length; i += 1) {
      if (BigInt(messages[i]!.sequence) <= BigInt(messages[i - 1]!.sequence)) {
        throw new Error(invalidMessage);
      }
    }
    return messages;
  };
  return signal ? withFieldRequestDeadline(signal, run) : run();
}

export async function sendCustomerPortalChatMessage(
  client: SupabaseClient,
  token: string,
  input: { roomId: string; operationId: string; body: string; images?: readonly string[] },
  signal?: AbortSignal,
): Promise<CustomerPortalChatMessage> {
  signal?.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  if (!isUuid(input.roomId) || !isUuid(input.operationId)) {
    throw new Error('聊天室或操作编号无效，请重试。');
  }
  const trimmedBody = typeof input.body === 'string' ? input.body.trim() : '';
  const images = chatMessageImages(input.images === undefined ? [] : input.images, input.roomId, '请选择当前聊天室的图片，最多 3 张且不可重复。');
  if (typeof input.body !== 'string' || (!trimmedBody && !images.length) || [...trimmedBody].length > 2000 || NOTE_CONTROLS_RE.test(input.body)) {
    throw new Error('请输入 1–2000 个字符的有效消息内容，且不要包含无效控制字符。');
  }

  const run = async (deadline?: AbortSignal) => {
    const request = client.rpc('customer_portal_send_chat_message', {
      p_token: normalizedToken,
      p_operation_id: input.operationId,
      p_room_id: input.roomId,
      p_body: trimmedBody,
      ...(input.images === undefined ? {} : { p_images: images }),
    });
    const { data, error } = await (deadline ? request.abortSignal(deadline) : request);
    deadline?.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'chat_send' });

    const invalidMessage = '消息发送结果无法核对，请刷新聊天记录确认。';
    const message = decodePortalChatMessage(data, input.roomId, invalidMessage);
    if (message.id !== input.operationId || message.authorKind !== 'customer_portal' || !message.isOwn || message.kind !== 'message'
      || (message.images?.length ?? 0) !== images.length || images.some((path, index) => path !== message.images?.[index])) {
      throw new Error(invalidMessage);
    }
    return message;
  };
  return signal ? withFieldRequestDeadline(signal, run) : run();
}

export async function loadCustomerPortalSnapshot(
  client: SupabaseClient,
  token: string,
  signal: AbortSignal,
): Promise<CustomerPortalSnapshot> {
  signal.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_snapshot', {
      p_token: normalizedToken,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'snapshot' });
    return decodePortalSnapshot(data);
  });
}

function validateOptionalBoothMetadata(input: {
  boothName?: string | null;
  boothInfoUrl?: string | null;
  catalogImages?: readonly string[];
}): { boothName?: string; boothInfoUrl?: string; catalogImages?: string[] } {
  const result: { boothName?: string; boothInfoUrl?: string; catalogImages?: string[] } = {};
  if (input.boothName !== undefined && input.boothName !== null) {
    if (typeof input.boothName !== 'string' || TEXT_CONTROLS_RE.test(input.boothName)) {
      throw new Error('社团名最多 200 个字符，且不要包含控制字符。');
    }
    const trimmed = input.boothName.trim();
    if ([...trimmed].length > 200) {
      throw new Error('社团名最多 200 个字符，且不要包含控制字符。');
    }
    if (trimmed.length > 0) result.boothName = trimmed;
  }
  if (input.boothInfoUrl !== undefined && input.boothInfoUrl !== null) {
    if (typeof input.boothInfoUrl !== 'string') {
      throw new Error('请填写有效的摊位链接（仅支持 http:// 或 https://）。');
    }
    if (input.boothInfoUrl.trim().length > 0) {
      const normalized = normalizeBoothInfoUrl(input.boothInfoUrl);
      if (!normalized) {
        throw new Error('请填写有效的摊位链接（仅支持 http:// 或 https://）。');
      }
      result.boothInfoUrl = normalized;
    }
  }
  if (input.catalogImages !== undefined) {
    const validated = validateCatalogImageList(input.catalogImages);
    if (validated.length > 0) result.catalogImages = validated;
  }
  return result;
}

function decodeBoothFillResult(
  value: unknown,
  expected: { boothId: string; joinedBoothId: string | null; revision?: string; strictEnvelope: boolean },
  message: string,
): CustomerPortalBoothFillResult {
  const row = asRecord(value, message);
  const rawBoothId = row.boothId === undefined && !expected.strictEnvelope ? expected.boothId : row.boothId;
  const rawJoinedBoothId = row.joinedBoothId === undefined && !expected.strictEnvelope
    ? expected.joinedBoothId
    : row.joinedBoothId;
  const rawRevision = row.revision === undefined && !expected.strictEnvelope ? expected.revision : row.revision;
  if (
    !isUuid(rawBoothId)
    || rawBoothId.toLowerCase() !== expected.boothId.toLowerCase()
    || (rawJoinedBoothId !== null && !isUuid(rawJoinedBoothId))
    || (expected.joinedBoothId === null
      ? rawJoinedBoothId !== null
      : rawJoinedBoothId === null || rawJoinedBoothId.toLowerCase() !== expected.joinedBoothId.toLowerCase())
    || typeof row.boothNameFilled !== 'boolean'
    || typeof row.boothInfoUrlFilled !== 'boolean'
    || typeof row.catalogImagesFilled !== 'boolean'
    || !isNonNegativeSafeInt(row.catalogImageCount) || row.catalogImageCount > CUSTOMER_PORTAL_MAX_CATALOG_IMAGES
    || typeof rawRevision !== 'string' || !REVISION_RE.test(rawRevision)
  ) {
    throw new Error(message);
  }
  return {
    boothId: rawBoothId,
    joinedBoothId: rawJoinedBoothId,
    boothNameFilled: row.boothNameFilled,
    boothInfoUrlFilled: row.boothInfoUrlFilled,
    catalogImagesFilled: row.catalogImagesFilled,
    catalogImageCount: row.catalogImageCount,
    revision: rawRevision,
  };
}

export async function addCustomerPortalDemand(
  client: SupabaseClient,
  token: string,
  draft: CustomerPortalAddDraft,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalAddResult> {
  signal.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  if (!isUuid(operationId)) throw new Error('操作编号无效，请重试。');
  if (!isUuid(draft.boothId)) throw new Error('请选择有效的摊位。');
  if (draft.joinedBoothId !== undefined && (!isUuid(draft.joinedBoothId) || draft.joinedBoothId.toLowerCase() === draft.boothId.toLowerCase())) {
    throw new Error('请选择有效的合摊编号。');
  }
  if (draft.priority !== undefined && !isDemandPriority(draft.priority)) throw new Error('请选择有效的优先级。');
  if (!Array.isArray(draft.items) || draft.items.length < 1 || draft.items.length > 50) {
    throw new Error('请填写 1 至 50 项商品需求。');
  }

  let validatedNote: string | undefined;
  if (draft.note !== undefined && draft.note !== null) {
    const noteText = validateNote(draft.note);
    if (noteText.length > 0) validatedNote = noteText;
  }
  const boothMetadataInput = validateOptionalBoothMetadata(draft);

  const seenTaskIds = new Set<string>();
  const items = draft.items.map((item, index) => {
    const taskId = item.taskId === undefined ? deriveDeterministicTaskId(operationId, index) : item.taskId;
    if (!isUuid(taskId) || seenTaskIds.has(taskId)) {
      throw new Error('每项商品的任务编号必须唯一且有效。');
    }
    seenTaskIds.add(taskId);
    const images = item.images === undefined ? [] : validateDemandImageList(item.images);
    const name = validateItemName(item.name);
    if (!isQuantity(item.quantity)) {
      throw new Error('购买数量须为 1 至 1,000,000 的整数。');
    }
    if ((item.referenceUnitPriceMinor !== undefined && !isNullableMinor(item.referenceUnitPriceMinor))
      || (item.maxUnitPriceMinor !== undefined && !isNullableMinor(item.maxUnitPriceMinor))) {
      throw new Error('单价须为空或非负整数。');
    }
    return {
      taskId,
      name,
      quantity: item.quantity,
      ...(images.length ? { images } : {}),
      ...(item.referenceUnitPriceMinor === undefined ? {} : { referenceUnitPriceMinor: item.referenceUnitPriceMinor }),
      ...(item.maxUnitPriceMinor === undefined ? {} : { maxUnitPriceMinor: item.maxUnitPriceMinor }),
    };
  });

  const command: Record<string, unknown> = {
    boothId: draft.boothId,
    ...(draft.joinedBoothId !== undefined ? { joinedBoothId: draft.joinedBoothId } : {}),
    ...(draft.priority === undefined ? {} : { priority: draft.priority }),
    ...(validatedNote !== undefined ? { note: validatedNote } : {}),
    ...boothMetadataInput,
    items,
  };
  const joinedBooth = draft.joinedBoothId !== undefined;

  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_add_demand', {
      p_token: normalizedToken,
      p_operation_id: operationId,
      p_command: command,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'add', joinedBooth });

    const message = '新增需求结果无法确认，请刷新页面核对。';
    const row = asRecord(data, message);
    if (!Array.isArray(row.taskIds)
      || row.taskIds.length !== items.length
      || !row.taskIds.every(isUuid)
      || new Set(row.taskIds).size !== row.taskIds.length
      || typeof row.revision !== 'string' || !REVISION_RE.test(row.revision)) {
      throw new Error(message);
    }
    const boothMetadata = row.boothMetadata === undefined || row.boothMetadata === null
      ? undefined
      : decodeBoothFillResult(
          row.boothMetadata,
          { boothId: draft.boothId, joinedBoothId: draft.joinedBoothId ?? null, revision: row.revision, strictEnvelope: false },
          message,
        );
    return {
      taskIds: [...row.taskIds],
      revision: row.revision,
      ...(boothMetadata ? { boothMetadata } : {}),
    };
  });
}

export async function fillCustomerPortalBoothMetadata(
  client: SupabaseClient,
  token: string,
  input: CustomerPortalBoothFillInput,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalBoothFillResult> {
  signal.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  if (!isUuid(operationId)) throw new Error('操作编号无效，请重试。');
  if (!isUuid(input.boothId)) throw new Error('请选择有效的摊位。');
  if (input.joinedBoothId !== undefined && (!isUuid(input.joinedBoothId) || input.joinedBoothId.toLowerCase() === input.boothId.toLowerCase())) {
    throw new Error('请选择有效的合摊编号。');
  }
  const metadata = validateOptionalBoothMetadata(input);
  if (metadata.boothName === undefined && metadata.boothInfoUrl === undefined && metadata.catalogImages === undefined) {
    throw new Error('请至少填写社团名、摊位链接或品书图中的一项。');
  }

  const command: Record<string, unknown> = {
    boothId: input.boothId,
    ...(input.joinedBoothId !== undefined ? { joinedBoothId: input.joinedBoothId } : {}),
    ...metadata,
  };
  const joinedBooth = input.joinedBoothId !== undefined;

  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_fill_booth_metadata', {
      p_token: normalizedToken,
      p_operation_id: operationId,
      p_command: command,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'fill_booth', joinedBooth });

    return decodeBoothFillResult(
      data,
      { boothId: input.boothId, joinedBoothId: input.joinedBoothId ?? null, strictEnvelope: true },
      '补录摊位资料结果无法确认，请刷新页面核对。',
    );
  });
}

export async function editCustomerPortalTask(
  client: SupabaseClient,
  token: string,
  patch: CustomerPortalEditPatch,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalEditResult> {
  signal.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  if (!isUuid(operationId)) throw new Error('操作编号无效，请重试。');
  if (!isUuid(patch.taskId) || typeof patch.expectedVersion !== 'string' || !POSITIVE_VERSION_RE.test(patch.expectedVersion)) {
    throw new Error('任务编号或版本号无效，请刷新页面后重试。');
  }

  const command: Record<string, unknown> = {
    taskId: patch.taskId,
    expectedVersion: patch.expectedVersion,
  };
  let changedFieldCount = 0;

  if (patch.demandImages !== undefined) {
    command.demandImages = validateDemandImageList(patch.demandImages);
    changedFieldCount += 1;
  }
  if (patch.itemName !== undefined) {
    command.itemName = validateItemName(patch.itemName);
    changedFieldCount += 1;
  }
  if (patch.quantityRequested !== undefined) {
    if (!isQuantity(patch.quantityRequested)) {
      throw new Error('购买数量须为 1 至 1,000,000 的整数。');
    }
    command.quantityRequested = patch.quantityRequested;
    changedFieldCount += 1;
  }
  if (patch.referenceUnitPriceMinor !== undefined) {
    if (!isNullableMinor(patch.referenceUnitPriceMinor)) {
      throw new Error('参考单价须为空或非负整数。');
    }
    command.referenceUnitPriceMinor = patch.referenceUnitPriceMinor;
    changedFieldCount += 1;
  }
  if (patch.maxUnitPriceMinor !== undefined) {
    if (!isNullableMinor(patch.maxUnitPriceMinor)) {
      throw new Error('单价上限须为空或非负整数。');
    }
    command.maxUnitPriceMinor = patch.maxUnitPriceMinor;
    changedFieldCount += 1;
  }
  if (patch.priority !== undefined) {
    if (!isDemandPriority(patch.priority)) {
      throw new Error('请选择有效的优先级。');
    }
    command.priority = patch.priority;
    changedFieldCount += 1;
  }
  if (patch.note !== undefined) {
    command.note = patch.note === null ? null : validateNote(patch.note);
    changedFieldCount += 1;
  }
  if (changedFieldCount === 0) {
    throw new Error('请至少修改一项商品资料后再保存。');
  }

  const expectedTaskId = patch.taskId;
  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_edit_task', {
      p_token: normalizedToken,
      p_operation_id: operationId,
      p_command: command,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'edit' });

    const message = '修改结果无法确认，请刷新页面核对。';
    const row = asRecord(data, message);
    if (row.taskId !== expectedTaskId
      || typeof row.taskVersion !== 'string' || !POSITIVE_VERSION_RE.test(row.taskVersion)
      || typeof row.revision !== 'string' || !REVISION_RE.test(row.revision)) {
      throw new Error(message);
    }
    return {
      taskId: row.taskId,
      taskVersion: row.taskVersion,
      revision: row.revision,
    };
  });
}

export type CustomerPortalBoothPriorityInput = {
  operationId: string;
  eventBoothId: string;
  eventDay?: string | null;
  priority: DemandPriority;
  expectedVersions?: Readonly<Record<string, string>>;
};

function decodeBoothVersions(value: unknown, message: string): Record<string, string> {
  const versions = asRecord(value, message);
  for (const [id, version] of Object.entries(versions)) {
    if (!isUuid(id) || typeof version !== 'string' || !POSITIVE_VERSION_RE.test(version)) throw new Error(message);
  }
  return { ...versions } as Record<string, string>;
}

export async function updateCustomerPortalBoothPriority(client: SupabaseClient, token: string, input: CustomerPortalBoothPriorityInput,
  signal: AbortSignal) {
  signal.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  const { operationId, eventBoothId, eventDay = null, priority } = input;
  if (!isUuid(operationId) || !isUuid(eventBoothId) || (eventDay !== null && !isCalendarDay(eventDay)) || !isDemandPriority(priority)) {
    throw new Error('请核对摊位、日期及优先级。');
  }
  const expectedVersions = input.expectedVersions === undefined ? undefined : decodeBoothVersions(input.expectedVersions, '任务版本无效，请刷新后重试。');
  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_update_booth_priority', {
      p_token: normalizedToken, p_operation_id: operationId,
      p_command: { eventBoothId, eventDay, priority, ...(expectedVersions && { expectedVersions }) },
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'edit' });
    const message = '摊位优先级保存结果无法确认，请刷新核对。';
    const row = asRecord(data, message);
    const updatedTaskVersions = decodeBoothVersions(row.updatedTaskVersions, message);
    const ids = Object.keys(updatedTaskVersions);
    if (row.eventBoothId !== eventBoothId || row.eventDay !== eventDay || row.priority !== priority || !ids.length
      || typeof row.revision !== 'string' || !REVISION_RE.test(row.revision)
      || (expectedVersions && (ids.length !== Object.keys(expectedVersions).length
        || ids.some(id => !Object.hasOwn(expectedVersions, id) || BigInt(updatedTaskVersions[id]) !== BigInt(expectedVersions[id]) + 1n)))) throw new Error(message);
    return { eventBoothId, eventDay, priority, updatedTaskVersions, revision: row.revision };
  });
}

export async function removeCustomerPortalTask(
  client: SupabaseClient,
  token: string,
  input: { taskId: string; expectedVersion: string },
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalRemoveResult> {
  signal.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  if (!isUuid(operationId)) throw new Error('操作编号无效，请重试。');
  if (!isUuid(input.taskId) || typeof input.expectedVersion !== 'string' || !POSITIVE_VERSION_RE.test(input.expectedVersion)) {
    throw new Error('任务编号或版本号无效，请刷新页面后重试。');
  }

  const command = {
    taskId: input.taskId,
    expectedVersion: input.expectedVersion,
  };
  const expectedTaskId = input.taskId;

  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_remove_task', {
      p_token: normalizedToken,
      p_operation_id: operationId,
      p_command: command,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'remove' });

    const message = '删除结果无法确认，请刷新页面核对。';
    const row = asRecord(data, message);
    if (row.taskId !== expectedTaskId
      || typeof row.revision !== 'string' || !REVISION_RE.test(row.revision)) {
      throw new Error(message);
    }
    return {
      taskId: row.taskId,
      revision: row.revision,
    };
  });
}

export type EventCustomerRenameInput = { sourceCustomerId: string; targetName: string };
export type EventCustomerRenamePreview = {
  sourceCustomerId: string;
  targetCustomerId: string | null;
  targetName: string;
  mode: 'noop' | 'rename' | 'merge';
  linkAction: 'none' | 'transfer' | 'revoke' | 'keep' | 'unavailable' | 'replace_expired';
  sourceTaskCount: number;
  targetTaskCount: number;
  previewKey: string;
};
export type EventCustomerRenameResult = EventCustomerRenamePreview & { targetCustomerId: string; changedTaskCount: number };

async function renameCustomerRequest(scope: TaskManagementScope, input: EventCustomerRenameInput, signal: AbortSignal,
  command?: { operationId: string; allowMerge: boolean; previewKey: string }) {
  signal.throwIfAborted();
  validateManagerScope(scope);
  const targetName = input.targetName.trim();
  if (!isUuid(input.sourceCustomerId) || !targetName || [...targetName].length > 200 || TEXT_CONTROLS_RE.test(input.targetName)) {
    throw new Error('请填写 1–200 个字符的客户名称，且不要包含控制字符。');
  }
  if (command && (!isUuid(command.operationId) || !LOWER_HEX_TOKEN_RE.test(command.previewKey))) throw new Error('请重新预览后再提交。');
  const row = await withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(scope.client, scope.userId, deadline);
    const { data, error } = await scope.client.rpc(command ? 'execute_event_customer_rename_merge' : 'preview_event_customer_rename_merge', {
      p_team_id: scope.teamId, p_event_id: scope.eventId, p_source_customer_id: input.sourceCustomerId, p_target_name: targetName,
      ...(command && { p_operation_id: command.operationId, p_allow_merge: command.allowMerge, p_expected_preview_key: command.previewKey }),
    }).setHeader('Authorization', bearer).abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(scope.client, scope.userId, deadline);
    if (error) {
      if (error.code === '42501') throw new CustomerPortalAccessError('当前账号无法修改本活动中的该客户。');
      if (error.code === '23514') throw new CustomerPortalLockedError(error.message);
      if (isConflictCode(error.code) || error.message === 'TARGET_EXISTS_REQUIRES_MERGE_CONFIRM') {
        throw new CustomerPortalConflictError('客户资料已变更，请核对最新预览后再确认。');
      }
      if (error.code === '22023') throw new Error(error.message);
      throw new Error('暂时无法确认客户名修改结果，请重试。');
    }
    return asRecord(data, '客户名修改结果无效，请刷新核对。');
  });
  if (row.sourceCustomerId !== input.sourceCustomerId || typeof row.targetName !== 'string' || row.targetName.trim() !== targetName
    || (row.targetCustomerId !== null && !isUuid(row.targetCustomerId)) || !isPortalCounter(row.sourceTaskCount)
    || !isPortalCounter(row.targetTaskCount) || typeof row.previewKey !== 'string' || !LOWER_HEX_TOKEN_RE.test(row.previewKey)
    || (row.linkAction !== 'none' && row.linkAction !== 'transfer' && row.linkAction !== 'revoke'
      && row.linkAction !== 'replace_expired' && row.linkAction !== 'keep' && row.linkAction !== 'unavailable')
    || (row.mode !== 'noop' && row.mode !== 'rename' && row.mode !== 'merge')
    || (row.mode === 'noop' && row.targetCustomerId !== input.sourceCustomerId)
    || (row.mode === 'merge' && (!row.targetCustomerId || row.targetCustomerId === input.sourceCustomerId))
    || (command && row.previewKey !== command.previewKey)) throw new Error('客户名修改结果无效，请刷新核对。');
  const preview: EventCustomerRenamePreview = { sourceCustomerId: input.sourceCustomerId, targetCustomerId: row.targetCustomerId,
    targetName: row.targetName, sourceTaskCount: row.sourceTaskCount, targetTaskCount: row.targetTaskCount,
    previewKey: row.previewKey, mode: row.mode, linkAction: row.linkAction };
  return { preview, changedTaskCount: row.changedTaskCount };
}

export async function previewEventCustomerRenameMerge(scope: TaskManagementScope, input: EventCustomerRenameInput,
  signal: AbortSignal): Promise<EventCustomerRenamePreview> {
  return (await renameCustomerRequest(scope, input, signal)).preview;
}

export async function executeEventCustomerRenameMerge(scope: TaskManagementScope,
  input: EventCustomerRenameInput & { allowMerge: boolean; previewKey: string }, operationId: string,
  signal: AbortSignal): Promise<EventCustomerRenameResult> {
  const { preview, changedTaskCount } = await renameCustomerRequest(scope, input, signal,
    { operationId, allowMerge: input.allowMerge, previewKey: input.previewKey });
  if (!preview.targetCustomerId || !isPortalCounter(changedTaskCount)) throw new Error('客户名修改结果无效，请刷新核对。');
  return { ...preview, targetCustomerId: preview.targetCustomerId, changedTaskCount };
}

type SettingsRpc = 'save_customer_portal_profile' | 'delete_customer_portal_profile' | 'update_customer_portal_event_settings';

async function portalSettingsRequest(scope: TaskManagementScope, rpc: SettingsRpc, params: Record<string, unknown>,
  operationId: string, signal: AbortSignal): Promise<Record<string, unknown>> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  if (!isUuid(operationId)) throw new Error('团队、账号或操作编号无效。');
  const { client, teamId, userId } = scope;
  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc(rpc, { p_team_id: teamId, p_event_id: scope.eventId, p_operation_id: operationId, ...params })
      .setHeader('Authorization', bearer).abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) {
      if (error.code === '42501') throw new CustomerPortalAccessError('当前账号无权管理所选的活动设置或活动设定档。');
      if (isConflictCode(error.code)) throw new CustomerPortalConflictError('设置已更新，请刷新后重试。');
      if (error.code === '23514' && rpc === 'save_customer_portal_profile') throw new Error('每个活动最多可保存 30 个设定档。');
      if (error.code === '23505' && error.message?.trim() === 'A portal profile with this name already exists.') throw new Error('已有同名活动设定档。');
      if (error.code === '23505') throw new Error('此操作编号已保存过其他内容，请刷新后核对。');
      throw new Error('暂时无法保存更改，请核对设置后重试。');
    }
    return asRecord(data, '保存结果无法确认，请刷新核对。');
  });
}

export async function updateCustomerPortalEventSettings(scope: TaskManagementScope, input: CustomerPortalUpdateEventSettingsInput,
  operationId: string, signal: AbortSignal): Promise<CustomerPortalEventSettings> {
  validateManagerScope(scope);
  const message = '活动分享设置无效。';
  if (!isPortalCounter(input.expectedRevision) || !ACCESS_MODES.has(input.defaultAccessMode)
    || (input.allowRealtimeImport !== undefined && typeof input.allowRealtimeImport !== 'boolean')
    || (input.cutoffLocked !== undefined && typeof input.cutoffLocked !== 'boolean')
    || (input.showProductQuickPresets !== undefined && typeof input.showProductQuickPresets !== 'boolean')
    || (input.sourceProfileId != null && !isUuid(input.sourceProfileId))) throw new Error(message);
  const validatedIntakeDefaults = input.intakeDefaults === undefined ? undefined : validateIntakeDefaultsInput(input.intakeDefaults);
  if (validatedIntakeDefaults && !validatedIntakeDefaults.ok) throw new Error(validatedIntakeDefaults.error);
  const row = await portalSettingsRequest(scope, 'update_customer_portal_event_settings', {
    p_expected_revision: input.expectedRevision,
    p_settings: {
      defaultAccessMode: input.defaultAccessMode, defaultExpiryDays: expiryDays(input.defaultExpiryDays, message),
      ...(input.defaultChatPermissions === undefined ? {} : { defaultChatPermissions: chatPermissionInput(input.defaultChatPermissions) }),
      ...(input.allowRealtimeImport === undefined ? {} : { allowRealtimeImport: input.allowRealtimeImport }),
      ...(input.cutoffLocked === undefined ? {} : { cutoffLocked: input.cutoffLocked }),
      ...(input.showProductQuickPresets === undefined ? {} : { showProductQuickPresets: input.showProductQuickPresets }),
      ...(validatedIntakeDefaults ? { intakeDefaults: validatedIntakeDefaults.value } : {}),
      fieldPolicy: decodeFieldPolicy(input.fieldPolicy, message), notice: noticeInput(input.notice, message),
      ...(input.sourceProfileId === undefined ? {} : { sourceProfileId: input.sourceProfileId }),
    },
  }, operationId, signal);
  const settings = decodeEventSettings(row.eventSettings, message);
  if (!settings.configured || settings.revision !== input.expectedRevision + 1) throw new Error(message);
  return settings;
}

export async function saveCustomerPortalProfile(scope: TaskManagementScope, input: CustomerPortalSaveProfileInput,
  operationId: string, signal: AbortSignal): Promise<CustomerPortalProfile> {
  const message = '活动设定档资料无效。';
  if ('label' in input && (input as Record<string, unknown>).label !== undefined) throw new Error(message);
  const { profileId = null, expectedRevision = null } = input;
  if (profileId === null ? expectedRevision !== null
    : !isUuid(profileId) || !isPortalCounter(expectedRevision) || expectedRevision < 1) throw new Error(message);
  const { isDefault = false, accessMode = 'editable', defaultExpiryDays = null } = input;
  if (typeof isDefault !== 'boolean' || !ACCESS_MODES.has(accessMode)
    || (input.scopeKind !== undefined && !isCustomerPortalProfileScopeKind(input.scopeKind))
    || (input.expiryMode !== undefined && !isCustomerPortalProfileExpiryMode(input.expiryMode))
    || (input.expiryExactAt !== undefined && input.expiryExactAt !== null && !isTimestamp(input.expiryExactAt))
    || (input.intakeChildExpiryMode !== undefined && !isCustomerPortalIntakeChildExpiryMode(input.intakeChildExpiryMode))
    || (input.intakeChildExpiryOffsetDays !== undefined && !isOffsetDays(input.intakeChildExpiryOffsetDays))
    || (input.intakeChildExpiryExactAt !== undefined && input.intakeChildExpiryExactAt !== null && !isTimestamp(input.intakeChildExpiryExactAt))
    || (input.intakeShowTeamName !== undefined && typeof input.intakeShowTeamName !== 'boolean')
    || (input.intakeShowEventName !== undefined && typeof input.intakeShowEventName !== 'boolean')
    || (input.allowRealtimeImport !== undefined && typeof input.allowRealtimeImport !== 'boolean')
    || (input.cutoffLocked !== undefined && typeof input.cutoffLocked !== 'boolean')
    || (input.showProductQuickPresets !== undefined && typeof input.showProductQuickPresets !== 'boolean')) throw new Error(message);

  let resolvedDefaultExpiryDays: number | null;
  let resolvedExpiryExactAt: string | null | undefined = input.expiryExactAt;
  if (input.expiryMode !== undefined) {
    if (input.expiryMode === 'days') {
      resolvedDefaultExpiryDays = expiryDays(defaultExpiryDays, message);
      if (resolvedDefaultExpiryDays === null) throw new Error(message);
      if (input.expiryExactAt !== undefined && input.expiryExactAt !== null) throw new Error(message);
      resolvedExpiryExactAt = null;
    } else if (input.expiryMode === 'exact_datetime') {
      if (typeof input.expiryExactAt !== 'string' || !isTimestamp(input.expiryExactAt)) throw new Error(message);
      resolvedDefaultExpiryDays = null;
      resolvedExpiryExactAt = input.expiryExactAt;
    } else {
      if (input.expiryExactAt !== undefined && input.expiryExactAt !== null) throw new Error(message);
      resolvedDefaultExpiryDays = null;
      resolvedExpiryExactAt = null;
    }
  } else {
    if (input.expiryExactAt !== undefined && input.expiryExactAt !== null) throw new Error(message);
    resolvedDefaultExpiryDays = expiryDays(defaultExpiryDays, message);
  }

  let resolvedIntakeChildDays: number | null | undefined;
  let resolvedIntakeChildOffsetDays: number | undefined;
  let resolvedIntakeChildExactAt: string | null | undefined;
  if (input.intakeChildExpiryMode !== undefined) {
    const childMode = input.intakeChildExpiryMode;
    if (childMode === 'days') {
      const days = expiryDays(input.intakeChildExpiryDays ?? null, message);
      if (days === null) throw new Error(message);
      if (input.intakeChildExpiryExactAt !== undefined && input.intakeChildExpiryExactAt !== null) throw new Error(message);
      resolvedIntakeChildDays = days;
      resolvedIntakeChildExactAt = null;
      resolvedIntakeChildOffsetDays = 0;
    } else if (childMode === 'custom') {
      const exactAt = input.intakeChildExpiryExactAt ?? null;
      const rawDays = input.intakeChildExpiryDays ?? null;
      if (exactAt !== null && rawDays !== null && rawDays !== 0) throw new Error(message);
      if (exactAt !== null) {
        resolvedIntakeChildExactAt = exactAt;
        resolvedIntakeChildDays = null;
      } else {
        resolvedIntakeChildExactAt = null;
        if (rawDays === null || rawDays === 0) {
          resolvedIntakeChildDays = null;
        } else {
          resolvedIntakeChildDays = expiryDays(rawDays, message);
        }
      }
      resolvedIntakeChildOffsetDays = 0;
    } else if (childMode === 'follow_mother' || childMode === 'inherit') {
      if (input.intakeChildExpiryDays !== undefined && input.intakeChildExpiryDays !== null) throw new Error(message);
      if (input.intakeChildExpiryExactAt !== undefined && input.intakeChildExpiryExactAt !== null) throw new Error(message);
      resolvedIntakeChildDays = null;
      resolvedIntakeChildExactAt = null;
      resolvedIntakeChildOffsetDays = input.intakeChildExpiryOffsetDays ?? 0;
    } else {
      if (input.intakeChildExpiryDays !== undefined && input.intakeChildExpiryDays !== null) throw new Error(message);
      if (input.intakeChildExpiryExactAt !== undefined && input.intakeChildExpiryExactAt !== null) throw new Error(message);
      resolvedIntakeChildDays = null;
      resolvedIntakeChildExactAt = null;
      resolvedIntakeChildOffsetDays = 0;
    }
  } else {
    if (input.intakeChildExpiryOffsetDays !== undefined) resolvedIntakeChildOffsetDays = input.intakeChildExpiryOffsetDays;
    if (input.intakeChildExpiryDays !== undefined) {
      resolvedIntakeChildDays = input.intakeChildExpiryDays === 0 ? null : expiryDays(input.intakeChildExpiryDays, message);
    }
    if (input.intakeChildExpiryExactAt !== undefined) resolvedIntakeChildExactAt = input.intakeChildExpiryExactAt;
  }

  const validatedIntakeDefaults = input.intakeDefaults === undefined ? undefined : validateIntakeDefaultsInput(input.intakeDefaults);
  if (validatedIntakeDefaults && !validatedIntakeDefaults.ok) throw new Error(validatedIntakeDefaults.error);
  const row = await portalSettingsRequest(scope, 'save_customer_portal_profile', {
    p_profile_id: profileId, p_expected_revision: expectedRevision,
    p_payload: {
      ...(input.scopeKind === undefined ? {} : { scopeKind: input.scopeKind }),
      name: profileName(input.name, message, true), description: portalText(input.description ?? '', 300, true, false, message),
      isDefault, accessMode, defaultExpiryDays: resolvedDefaultExpiryDays,
      ...(input.expiryMode === undefined ? {} : { expiryMode: input.expiryMode }),
      ...(resolvedExpiryExactAt === undefined ? {} : { expiryExactAt: resolvedExpiryExactAt }),
      ...(input.intakeChildExpiryMode === undefined ? {} : { intakeChildExpiryMode: input.intakeChildExpiryMode }),
      ...(resolvedIntakeChildOffsetDays === undefined ? {} : { intakeChildExpiryOffsetDays: resolvedIntakeChildOffsetDays }),
      ...(resolvedIntakeChildDays === undefined ? {} : { intakeChildExpiryDays: resolvedIntakeChildDays }),
      ...(resolvedIntakeChildExactAt === undefined ? {} : { intakeChildExpiryExactAt: resolvedIntakeChildExactAt }),
      ...(input.intakeShowTeamName === undefined ? {} : { intakeShowTeamName: input.intakeShowTeamName }),
      ...(input.intakeShowEventName === undefined ? {} : { intakeShowEventName: input.intakeShowEventName }),
      ...(input.defaultChatPermissions === undefined ? {} : { defaultChatPermissions: chatPermissionInput(input.defaultChatPermissions) }),
      ...(input.allowRealtimeImport === undefined ? {} : { allowRealtimeImport: input.allowRealtimeImport }),
      ...(input.cutoffLocked === undefined ? {} : { cutoffLocked: input.cutoffLocked }),
      ...(input.showProductQuickPresets === undefined ? {} : { showProductQuickPresets: input.showProductQuickPresets }),
      ...(validatedIntakeDefaults ? { intakeDefaults: validatedIntakeDefaults.value } : {}),
      fieldPolicy: decodeFieldPolicy(input.fieldPolicy, message), notice: noticeInput(input.notice, message),
    },
  }, operationId, signal);
  const profile = decodeProfile(row.profile, message);
  if ((profileId !== null && profile.profileId.toLowerCase() !== profileId.toLowerCase())
    || profile.revision !== (expectedRevision ?? 0) + 1) throw new Error(message);
  return profile;
}

export async function deleteCustomerPortalProfile(scope: TaskManagementScope, input: CustomerPortalDeleteProfileInput,
  operationId: string, signal: AbortSignal): Promise<{ profileId: string; archivedAt: string }> {
  const message = '活动设定档编号或版本无效。';
  if (!isUuid(input.profileId) || !isPortalCounter(input.expectedRevision) || input.expectedRevision < 1) throw new Error(message);
  const row = await portalSettingsRequest(scope, 'delete_customer_portal_profile', {
    p_profile_id: input.profileId, p_expected_revision: input.expectedRevision,
  }, operationId, signal);
  if (!isUuid(row.profileId) || row.profileId.toLowerCase() !== input.profileId.toLowerCase() || !isTimestamp(row.archivedAt)) {
    throw new Error('删除结果无法确认，请刷新核对。');
  }
  return { profileId: row.profileId, archivedAt: row.archivedAt };
}

export function sameCustomerPortalFieldPolicy(a: CustomerPortalFieldPolicy | null | undefined,
  b: CustomerPortalFieldPolicy | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null;
  if ((a.allowedPriorities === undefined) !== (b.allowedPriorities === undefined)
    || normalizeAllowedPriorities(a.allowedPriorities ?? []).join() !== normalizeAllowedPriorities(b.allowedPriorities ?? []).join()) return false;
  if ((a.aiAutofillEnabled ?? true) !== (b.aiAutofillEnabled ?? true)
    || (a.allowAiVision ?? true) !== (b.allowAiVision ?? true)
    || (a.allowCatalogImageUpload ?? true) !== (b.allowCatalogImageUpload ?? true)
    || (a.allowedAiModels === undefined) !== (b.allowedAiModels === undefined)
    || normalizeAllowedAiModels(a.allowedAiModels ?? []).join() !== normalizeAllowedAiModels(b.allowedAiModels ?? []).join()) return false;
  return a.allowAdd === b.allowAdd && a.allowRemove === b.allowRemove && FIELD_KEYS.every(key => a[key] === b[key]);
}

export function sameCustomerPortalNotice(a: CustomerPortalNoticeInput | CustomerPortalNoticeConfig | null | undefined,
  b: CustomerPortalNoticeInput | CustomerPortalNoticeConfig | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null;
  return a.enabled === b.enabled && a.title === b.title && a.body === b.body
    && (a.images?.length ?? 0) === (b.images?.length ?? 0)
    && (a.images ?? []).every((path, i) => path === b.images?.[i]);
}

export function summarizePortalFieldPolicy(
  policy: CustomerPortalFieldPolicy,
  eventPriorityMode: EventPriorityMode = 'three_tier',
  options?: { showProductQuickPresets?: boolean },
): string {
  const modes = { required: '必填', optional: '选填', hidden: '隐藏' };
  const parts = [policy.allowAdd ? '允许新增' : '禁止新增', policy.allowRemove ? '允许撤回' : '禁止撤回',
    ...FIELD_KEYS.map(key => key === 'priority' ? summarizePortalPriority(eventPriorityMode, policy) : FIELD_LABELS[key] + modes[policy[key]])];
  if (options?.showProductQuickPresets === false) {
    parts.push('隐藏商品名快捷按钮');
  }
  const ai = resolveEffectivePortalAiPolicy(policy);
  if (!ai.aiAutofillEnabled) {
    parts.push('关闭 AI 填单');
  } else {
    if (ai.allowedAiModels !== null && ai.allowedAiModels.length < TWEET_AI_MODELS.length) {
      parts.push(`AI 模型：${ai.allowedAiModels.map(id => TWEET_AI_MODEL_LABELS[id]).join('／')}`);
    }
    if (!ai.allowAiVision) {
      parts.push('AI 仅文字');
    }
  }
  if (!ai.allowCatalogImageUpload) {
    parts.push('禁止补空品书图');
  }
  return parts.join(' · ');
}

const chatImagePath = new RegExp(`^portal/(?:${imageUuidSegment}/){3}${imageUuidSegment}-[0-9a-f]{64}\\.(?:jpg|png|webp|gif)$`);

export function isCustomerPortalChatImagePath(value: unknown): value is string {
  return typeof value === 'string' && chatImagePath.test(value);
}

export function isSafePortalSignedChatImageUrl(client: SupabaseClient | null, url: unknown, expectedPath?: string): url is string {
  if (typeof url !== 'string' || url.length > 2048 || /[\s\\\u0000-\u001f\u007f-\u009f]/u.test(url)) return false;
  const raw = /^https?:\/\/([^/?#]+)(\/[^?#]*)\?/i.exec(url);
  if (!raw || raw[1].includes('@')) return false;
  try {
    const parsed = new URL(url);
    if (isCustomerPortalChatImagePath(expectedPath) && externalPortalGrant(parsed, raw[2], CUSTOMER_PORTAL_CHAT_IMAGE_BUCKET, expectedPath)) return true;
    const base = client?.['supabaseUrl'] || client?.['storageUrl'] || client?.['functionsUrl']
      || (portalCloudConfig.status === 'configured' ? portalCloudConfig.url : null);
    if (!base || parsed.origin !== new URL(base).origin || parsed.username || parsed.password) return false;
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) return false;
    const prefix = '/storage/v1/object/sign/' + CUSTOMER_PORTAL_CHAT_IMAGE_BUCKET + '/';
    if (raw[2] !== parsed.pathname || decodeURIComponent(parsed.pathname) !== parsed.pathname || !parsed.pathname.startsWith(prefix)) return false;
    const path = parsed.pathname.slice(prefix.length);
    return isCustomerPortalChatImagePath(path) && (expectedPath === undefined || path === expectedPath)
      && !!parsed.searchParams.get('token')?.trim();
  } catch { return false; }
}

export function createCustomerPortalChatImageDraft(discard: (paths: string[]) => void) {
  const pending = new Set<string>();
  return {
    add(path: string) { if (isCustomerPortalChatImagePath(path)) pending.add(path); },
    commit(paths: readonly string[] = []) { for (const path of paths) pending.delete(path); },
    retain(paths: readonly string[] = []) {
      const removed = [...pending].filter(path => !paths.includes(path));
      for (const path of removed) pending.delete(path);
      if (removed.length) discard(removed);
    },
    pending: () => [...pending],
  };
}

export function sameCustomerPortalChatPermissions(
  a: readonly CustomerPortalChatPermissionGrant[] | null | undefined,
  b: readonly CustomerPortalChatPermissionGrant[] | null | undefined,
): boolean {
  const left = [...(a ?? [])].sort((x, y) => x.roomId.localeCompare(y.roomId));
  const right = [...(b ?? [])].sort((x, y) => x.roomId.localeCompare(y.roomId));
  return left.length === right.length
    && left.every((item, i) => item.roomId === right[i]?.roomId && item.permission === right[i]?.permission);
}

export function summarizePortalChatPermissions(
  grants: readonly CustomerPortalChatPermissionGrant[] | null | undefined,
  chatRooms: readonly CustomerPortalChatRoomOption[] = [],
): string {
  const activeIds = chatRooms.length ? new Set(chatRooms.map(room => room.id)) : null;
  const effective = (grants ?? []).filter(g => !activeIds || activeIds.has(g.roomId));
  if (!effective.length) return '未开放聊天室';
  const writeCount = effective.filter(g => g.permission === 'write').length;
  const readCount = effective.filter(g => g.permission === 'read').length;
  const parts: string[] = [];
  if (writeCount > 0) parts.push(`${writeCount} 个可发言`);
  if (readCount > 0) parts.push(`${readCount} 个仅查看`);
  return parts.join(' · ');
}

export async function uploadCustomerPortalChatImage(client: SupabaseClient, token: string, roomId: string, file: File, signal: AbortSignal, options?: { hd?: boolean }): Promise<CustomerPortalChatImageUploadResult> {
  signal.throwIfAborted();
  const normalized = normalizeTokenForRpc(token);
  if (!isUuid(roomId)) throw new Error('聊天室编号无效。');
  const { file: prepared, effectiveProfile } = await prepareUploadImageDetailed(file,
    { profile: 'ephemeral', maxBytes: CUSTOMER_PORTAL_CHAT_IMAGE_MAX_BYTES, hd: options?.hd }, signal);
  if (!validDemandMime(prepared.type) || prepared.size < 1 || prepared.size > CUSTOMER_PORTAL_CHAT_IMAGE_MAX_BYTES) {
    throw new Error('请选择 8 MiB 以内的 JPEG、PNG、WebP 或 GIF 图片。');
  }
  const form = new FormData();
  form.set('file', prepared, (prepared.name.replace(/\.[^.]*$/, '') || 'image') + '.' + demandImageExtensions[prepared.type]);
  form.set('roomId', roomId);
  const row = await portalImageRequest(client, normalized, form, signal, 60_000, CUSTOMER_PORTAL_CHAT_IMAGE_FUNCTION);
  if (!chatImageInRoom(row.path, roomId) || !isSafePortalSignedChatImageUrl(client, row.url, row.path)
    || !validDemandMime(row.mimeType) || row.mimeType !== prepared.type || !row.path.endsWith('.' + demandImageExtensions[row.mimeType])
    || row.size !== prepared.size || !isNonNegativeSafeInt(row.size) || row.size < 1 || row.size > CUSTOMER_PORTAL_CHAT_IMAGE_MAX_BYTES
    || !isTimestamp(row.expiresAt)) throw new Error(invalidImageResponse);
  return { path: row.path, url: row.url, mimeType: row.mimeType, size: row.size, expiresAt: row.expiresAt, hd: effectiveProfile === 'catalog-hd' };
}

export async function signCustomerPortalChatImages(client: SupabaseClient, token: string, roomId: string, paths: readonly string[],
  signal: AbortSignal): Promise<CustomerPortalSignedChatImagesResult> {
  signal.throwIfAborted();
  if (!isUuid(roomId)) throw new Error('聊天室编号无效。');
  const normalized = normalizeTokenForRpc(token);
  const unique = [...new Set(paths.filter(path => chatImageInRoom(path, roomId)))];
  const urls: Record<string, string> = {};
  let expiresAt: string | undefined;
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const row = await portalImageRequest(client, normalized, { action: 'sign', roomId, paths: chunk }, signal, 15_000, CUSTOMER_PORTAL_CHAT_IMAGE_FUNCTION);
    if (!isRecord(row.urls) || !isTimestamp(row.expiresAt)) throw new Error(invalidImageResponse);
    for (const path of chunk) {
      const url = row.urls[path];
      if (isSafePortalSignedChatImageUrl(client, url, path)) urls[path] = url;
    }
    if (!expiresAt || Date.parse(row.expiresAt) < Date.parse(expiresAt)) expiresAt = row.expiresAt;
  }
  return { urls, expiresAt: expiresAt ?? new Date(Date.now() + 600_000).toISOString() };
}

export async function discardCustomerPortalChatImages(client: SupabaseClient, token: string, roomId: string, paths: readonly string[],
  signal: AbortSignal = new AbortController().signal): Promise<string[]> {
  try {
    signal.throwIfAborted();
    if (!isUuid(roomId)) return [];
    const normalized = normalizeTokenForRpc(token);
    const unique = [...new Set(paths.filter(path => chatImageInRoom(path, roomId)))];
    const discarded = new Set<string>();
    for (let i = 0; i < unique.length; i += 20) {
      const chunk = unique.slice(i, i + 20);
      const row = await portalImageRequest(client, normalized, { action: 'discard', roomId, paths: chunk }, signal, 15_000, CUSTOMER_PORTAL_CHAT_IMAGE_FUNCTION);
      if (!Array.isArray(row.discarded)) return [];
      for (const path of row.discarded) if (chunk.includes(path)) discarded.add(path);
    }
    return [...discarded];
  } catch { return []; }
}

type NoticeAck = Pick<CustomerPortalActiveNotice, 'version' | 'contentHash'>;

export function readPortalNoticeAck(linkId: string, storage?: Pick<Storage, 'getItem'> | null): NoticeAck | null {
  if (!isUuid(linkId)) return null;
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const value = target?.getItem(CUSTOMER_PORTAL_NOTICE_ACK_PREFIX + linkId.toLowerCase());
    const ack: unknown = value ? JSON.parse(value) : null;
    return isNoticeAck(ack) ? { version: ack.version, contentHash: ack.contentHash } : null;
  } catch {
    return null;
  }
}

export function writePortalNoticeAck(linkId: string, notice: NoticeAck, storage?: Pick<Storage, 'setItem'> | null): void {
  if (!isUuid(linkId) || !isNoticeAck(notice)) return;
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(CUSTOMER_PORTAL_NOTICE_ACK_PREFIX + linkId.toLowerCase(),
      JSON.stringify({ version: notice.version, contentHash: notice.contentHash }));
  } catch {
    // Some browsers deny or limit local storage.
  }
}

export function shouldShowPortalNotice(linkId: string, notice: CustomerPortalActiveNotice | null,
  storage?: Pick<Storage, 'getItem'> | null): boolean {
  if (!notice) return false;
  const ack = readPortalNoticeAck(linkId, storage);
  return !ack || ack.version !== notice.version || ack.contentHash !== notice.contentHash;
}
