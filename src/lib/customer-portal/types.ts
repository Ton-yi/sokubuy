import type { EventPriorityMode, ResolvedPriorityDisplayStyle } from '../../domain/priority.ts';
import type { NumberingRule } from '../../domain/types.ts';
import type { BoothExistingProductSource } from '../booth-product-catalog.ts';
import type { DemandPriority } from '../cloud-demand.ts';
import type { TweetAiModelId } from '../tweet-ai-autofill.ts';
import type { ProductQuickPreset } from '../team-product-quick-presets.ts';
import type {
  CustomerPortalIntakeDefaults, CustomerPortalIntakeChildExpiryMode, CustomerPortalIntakeLinkSummary,
  CustomerPortalCustomerIdentity, CustomerPortalRecoveryPinStatus, CustomerPortalScopeHallInfo,
} from '../customer-portal-intake-model.ts';

export type { CustomerPortalScopeHallInfo };

export type CustomerPortalEventStatus = 'draft' | 'prepared' | 'active' | 'settling' | 'closed' | 'archived';
export type CustomerPortalAccessMode = 'read_only' | 'editable';
export type CustomerPortalLinkStatus = 'active' | 'expired' | 'revoked';
export type CustomerPortalSourceType = 'manual' | 'portal' | 'external_hub';
export type CustomerPortalChatPermission = 'none' | 'read' | 'write';
export type CustomerPortalChatRoomKind = 'main' | 'day' | 'venue' | 'custom';
export type CustomerPortalChatRoomOption = {
  id: string;
  kind: CustomerPortalChatRoomKind;
  eventDay: string | null;
  venueId: string | null;
  hallId?: string | null;
  hallName?: string | null;
  sortOrder?: number;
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
  hallId?: string | null;
  hallName?: string | null;
  sortOrder?: number;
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
  | 'settlement_transfer_locked'
  | 'out_of_portal_scope';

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

export type CustomerPortalProfile = {
  intakeAllowedEventDays?: string[] | null;
  intakeAllowedHallIds?: string[] | null;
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
  intakeAllowedEventDays?: string[] | null;
  intakeAllowedHallIds?: string[] | null;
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

export type CustomerPortalEventHallOption = {
  id: string;
  name: string;
  venueId: string;
  venueName: string;
  sortOrder: number;
  mappedDays: string[];
};

export type CustomerPortalLinksResponse = {
  eventHalls?: CustomerPortalEventHallOption[];
  supportsIntakeScope?: boolean;
  eventPriorityMode: EventPriorityMode;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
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
  mapBoothHyphenated?: boolean;
  allowedEventDays?: string[] | null;
  allowedHalls?: CustomerPortalScopeHallInfo[] | null;
  aiBoothNoteEnabled?: boolean;
  priorityMode: EventPriorityMode;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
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
  recordedAt?: string;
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
  /** False when this day's booth dictionary was deferred on initial multi-day portal open. */
  boothsLoaded?: boolean;
  boothCount?: number;
  templateVersionId?: string | null;
  booths: CustomerPortalCatalogBooth[];
};

export type CustomerPortalCatalog = {
  days: (string | null)[];
  canAdd: boolean;
  halls: CustomerPortalCatalogHall[];
};

export type PortalBoothDictionaryEntry = {
  mapId: string;
  templateVersionId: string;
  booths: [id: string, code: string, prefix: string, number: number, suffix: string, cellId: string][];
};

export type CustomerPortalActiveBooth = Required<Pick<CustomerPortalCatalogBooth,
  'id' | 'hasIndependentTasks' | 'boothName' | 'boothInfoUrl' | 'hasCatalogImages' | 'existingProducts'
>> & Pick<CustomerPortalCatalogBooth, 'joinedBooth'>;

export type CustomerPortalSparseHall = Omit<CustomerPortalCatalogHall, 'booths'> & {
  templateVersionId: string | null;
  boothCount: number;
  activeBooths: CustomerPortalActiveBooth[];
};

export type DecodedPortalCatalog = Omit<CustomerPortalCatalog, 'halls'> & {
  halls: (CustomerPortalCatalogHall | CustomerPortalSparseHall)[];
};

export type DecodedPortalSnapshot = Omit<CustomerPortalSnapshot, 'catalog'> & {
  catalog: DecodedPortalCatalog | null;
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

export type CustomerPortalBoothPriorityInput = {
  operationId: string;
  eventBoothId: string;
  eventDay?: string | null;
  priority: DemandPriority;
  expectedVersions?: Readonly<Record<string, string>>;
};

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
