import { decodeEventPriorityMode, decodeResolvedPriorityDisplayStyle, resolveEffectivePortalPriorities, isDemandPriority } from '../../domain/priority.ts';
import type { NumberingRule } from '../../domain/types.ts';
import { normalizeBoothInfoUrl } from '../booth-info-url.ts';
import type { BoothExistingProductSource } from '../booth-product-catalog.ts';
import type { DemandPriority } from '../cloud-demand.ts';
import { decodeProductQuickPresetsList } from '../team-product-quick-presets.ts';
import { decodeCustomerIdentity, decodeRecoveryPinStatus, decodeScopeEventDays, decodeScopeHalls } from '../customer-portal-intake-model.ts';
import type { CustomerPortalAuthorizedChatRoom, CustomerPortalChatRoomKind, CustomerPortalCatalog, CustomerPortalCatalogBooth, CustomerPortalCatalogJoinedBooth, CustomerPortalEventStatus, CustomerPortalAccessMode, CustomerPortalLockReason, CustomerPortalInfo, CustomerPortalTask, CustomerPortalSourceType, CustomerPortalExternalImage, CustomerPortalPurchase } from './types.ts';
import type { CustomerPortalActiveBooth, DecodedPortalCatalog, DecodedPortalSnapshot, PortalBoothDictionaryEntry } from './types.ts';
import { restorePortalBooths } from './portal-booth-dictionary-cache.ts';
import { DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY } from './field-policy.ts';
import { asRecord, isUuid, CHAT_ROOM_KINDS, isCalendarDay, isNonNegativeSafeInt, EVENT_STATUSES, ACCESS_MODES, LOCK_REASONS, isTimestamp, TOKEN_HINT_RE, REVISION_RE, TEXT_CONTROLS_RE, decodeFieldPolicy, decodePriorityList, decodeActiveNotice, POSITIVE_VERSION_RE, isSnapshotQuantity, isNullableMinor, EXECUTION_STATUSES, RESULT_STATUSES, PROVISIONAL_RESULTS, SOURCE_TYPES, validateDemandImageList, isSafeHttpsImageUrl, isPurchaseQuantity, PURCHASE_RESULTS } from './codec.ts';

export function decodeOptionalBoothInfoUrl(value: unknown, message: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error(message);
  const normalized = normalizeBoothInfoUrl(value);
  if (!normalized) throw new Error(message);
  return normalized;
}

export function decodeNullableBoothInfoUrl(value: unknown, message: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error(message);
  const normalized = normalizeBoothInfoUrl(value);
  if (!normalized) throw new Error(message);
  return normalized;
}

export function decodePairTuple(value: unknown, message: string): [string, string] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length !== 2
    || typeof value[0] !== 'string' || !value[0]
    || typeof value[1] !== 'string' || !value[1]) {
    throw new Error(message);
  }
  return [value[0], value[1]];
}

export function decodeNumberingRule(value: unknown, message: string): NumberingRule | undefined {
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

export function decodeAuthorizedChatRooms(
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
      || (item.hallId !== undefined && item.hallId !== null && !isUuid(item.hallId))
      || (item.hallName !== undefined && item.hallName !== null && typeof item.hallName !== 'string')
      || (item.sortOrder !== undefined && !isNonNegativeSafeInt(item.sortOrder))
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
      ...(item.hallId !== undefined ? { hallId: item.hallId as string | null } : {}),
      ...(item.hallName !== undefined ? { hallName: item.hallName as string | null } : {}),
      ...(item.sortOrder !== undefined ? { sortOrder: item.sortOrder } : {}),
      label: item.label,
      permission: item.permission,
      canSend: item.canSend,
    };
  });
}

export function decodeOptionalExistingProducts(value: unknown, message: string): BoothExistingProductSource[] | undefined {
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

// Both RPC formats cross the same whitelist, including nested products and joined booths.
function decodeBoothMetadata(booth: Record<string, unknown>, message: string) {
  if (typeof booth.id !== 'string' || !booth.id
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
    ...(booth.hasIndependentTasks !== undefined ? { hasIndependentTasks: booth.hasIndependentTasks } : {}),
    ...(booth.boothName !== undefined ? { boothName: booth.boothName as string | null } : {}),
    ...(boothInfoUrl !== undefined ? { boothInfoUrl } : {}),
    ...(booth.hasCatalogImages !== undefined ? { hasCatalogImages: booth.hasCatalogImages } : {}),
    ...(existingProducts !== undefined ? { existingProducts } : {}),
    ...(joinedBooth ? { joinedBooth } : {}),
  };
}

export function decodePortalCatalog(value: unknown, message: string): DecodedPortalCatalog {
  const row = asRecord(value, message);
  if (!Array.isArray(row.days) || !row.days.every(day => day === null || isCalendarDay(day))
    || typeof row.canAdd !== 'boolean' || !Array.isArray(row.halls)) throw new Error(message);
  const halls = row.halls.map(entry => {
    const hall = asRecord(entry, message);
    if (typeof hall.id !== 'string' || !hall.id
      || (hall.day !== null && !isCalendarDay(hall.day))
      || typeof hall.name !== 'string' || typeof hall.venueName !== 'string'
      || (hall.mapId !== null && typeof hall.mapId !== 'string')
      || typeof hall.canAdd !== 'boolean') throw new Error(message);
    const numbering = decodeNumberingRule(hall.numbering, message);
    const base = {
      id: hall.id, day: hall.day, name: hall.name, venueName: hall.venueName, mapId: hall.mapId,
      ...(numbering ? { numbering } : {}), canAdd: hall.canAdd,
    };
    if (hall.activeBooths !== undefined) {
      if (hall.booths !== undefined || !Array.isArray(hall.activeBooths)
        || (hall.mapId !== null && !hall.mapId)
        || (hall.templateVersionId !== null && (typeof hall.templateVersionId !== 'string' || !hall.templateVersionId))
        || !isNonNegativeSafeInt(hall.boothCount) || hall.activeBooths.length > hall.boothCount) throw new Error(message);
      const seen = new Set<string>();
      const activeBooths = hall.activeBooths.map((item): CustomerPortalActiveBooth => {
        const meta = decodeBoothMetadata(asRecord(item, message), message);
        const { id, hasIndependentTasks, boothName, boothInfoUrl, hasCatalogImages, existingProducts } = meta;
        if (seen.has(id) || hasIndependentTasks === undefined || boothName === undefined || boothInfoUrl === undefined
          || hasCatalogImages === undefined || !existingProducts) throw new Error(message);
        seen.add(id);
        return { ...meta, hasIndependentTasks, boothName, boothInfoUrl, hasCatalogImages, existingProducts };
      });
      return { ...base, templateVersionId: hall.templateVersionId, boothCount: hall.boothCount, activeBooths };
    }
    if (!Array.isArray(hall.booths)) throw new Error(message);
    const booths = hall.booths.map((item): CustomerPortalCatalogBooth => {
      const booth = asRecord(item, message);
      if (typeof booth.code !== 'string' || !booth.code || typeof booth.prefix !== 'string'
        || !isNonNegativeSafeInt(booth.number) || typeof booth.suffix !== 'string'
        || (booth.cellId !== undefined && booth.cellId !== null && typeof booth.cellId !== 'string')) throw new Error(message);
      return {
        ...decodeBoothMetadata(booth, message),
        code: booth.code, prefix: booth.prefix, number: booth.number, suffix: booth.suffix,
        ...(typeof booth.cellId === 'string' ? { cellId: booth.cellId } : {}),
      };
    });
    return { ...base, booths };
  });
  return { days: [...row.days], canAdd: row.canAdd, halls };
}

export function mergePortalCatalog(
  catalog: DecodedPortalCatalog,
  dictionaries: ReadonlyMap<string, PortalBoothDictionaryEntry>,
  options?: { deferMissingDays?: ReadonlySet<string | null> },
): CustomerPortalCatalog {
  const deferDays = options?.deferMissingDays;
  const halls = catalog.halls.map(hall => {
    if ('booths' in hall) return hall;
    const { activeBooths: _activeBooths, templateVersionId, boothCount, ...base } = hall;
    if (!catalog.canAdd || !hall.mapId || !templateVersionId) {
      return { ...base, canAdd: false, booths: [] };
    }
    const entry = dictionaries.get(hall.mapId);
    if (!entry && deferDays?.has(hall.day)) {
      return { ...base, templateVersionId, boothCount, boothsLoaded: false, booths: [] };
    }
    return { ...base, booths: restorePortalBooths(hall, entry) };
  });
  return { days: catalog.days, canAdd: catalog.canAdd, halls };
}

export function decodePortalSnapshot(value: unknown): DecodedPortalSnapshot {
  const message = '客户清单资料无法识别，请刷新页面重试。';
  const root = asRecord(value, message);
  const portalRaw = asRecord(root.portal, message);
  const allowRealtimeImport = portalRaw.allowRealtimeImport === undefined ? true : portalRaw.allowRealtimeImport;
  const cutoffLocked = portalRaw.cutoffLocked === undefined ? false : portalRaw.cutoffLocked;
  const writeLockReason = portalRaw.writeLockReason === undefined ? null : portalRaw.writeLockReason;
  const showEventName = portalRaw.showEventName === undefined ? true : portalRaw.showEventName;
  if (!isUuid(portalRaw.linkId)
    || (portalRaw.aiBoothNoteEnabled !== undefined && typeof portalRaw.aiBoothNoteEnabled !== 'boolean')
    || (portalRaw.mapBoothHyphenated !== undefined && typeof portalRaw.mapBoothHyphenated !== 'boolean')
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
  const priorityDisplayStyle = decodeResolvedPriorityDisplayStyle(portalRaw.priorityDisplayStyle, message);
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
    ...(portalRaw.mapBoothHyphenated === undefined ? {} : { mapBoothHyphenated: portalRaw.mapBoothHyphenated }),
    ...(portalRaw.allowedEventDays === undefined ? {} : { allowedEventDays: decodeScopeEventDays(portalRaw.allowedEventDays, message) }),
    ...(portalRaw.allowedHalls === undefined ? {} : { allowedHalls: decodeScopeHalls(portalRaw.allowedHalls, message) }),
    ...(portalRaw.aiBoothNoteEnabled === undefined ? {} : { aiBoothNoteEnabled: portalRaw.aiBoothNoteEnabled }),
    priorityMode, priorityDisplayStyle, allowedPriorities, fieldPolicy,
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
      || typeof task.itemName !== 'string'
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
        || (task.itemName.trim() && rawPurchase.recordedAt === undefined)
        || (rawPurchase.recordedAt !== undefined && !isTimestamp(rawPurchase.recordedAt))) {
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
