import { isConflictCode } from '../conflict-code.ts';
import { FIELD_KEYS, FIELD_LABELS } from './field-policy.ts';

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

export const INVALID_PORTAL_ACCESS_MESSAGE = '此分享链接无效、已过期或已被主办团队撤销。';
export const READ_ONLY_SERVER_MESSAGE = 'This share link is read-only.';
export const DUPLICATE_CUSTOMER_NAME_SERVER_MESSAGE = 'A customer with this name already exists. Select the customer from the list.';

export function mapAnonPortalError(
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

export function mapManagerPortalError(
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
