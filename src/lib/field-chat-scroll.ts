import type { FieldChatAuthorKind, FieldChatMessage } from './field-chat.ts';

export type FieldChatAuthorGroupEntry = {
  authorId: string | null;
  authorKind?: FieldChatAuthorKind;
  portalCustomerId?: string | null;
  authorName?: string;
};

export function fieldChatAuthorGroupKey(message: FieldChatAuthorGroupEntry): string {
  return message.authorKind === 'customer_portal'
    ? 'customer:' + (message.portalCustomerId ?? message.authorName ?? '')
    : 'member:' + (message.authorId ?? '');
}

export function endsAuthorGroup(messages: readonly FieldChatAuthorGroupEntry[], index: number) {
  const message = messages[index];
  const next = messages[index + 1];
  return !!message && (!next || fieldChatAuthorGroupKey(next) !== fieldChatAuthorGroupKey(message));
}

/** Refreshing mention metadata must not retrigger scroll-to-end for identical rows. */
export function mergeFieldChatMessages(current: FieldChatMessage[], next: readonly FieldChatMessage[]): FieldChatMessage[] {
  const rows = new Map(current.map(item => [item.id, item]));
  let changed = false;
  for (const message of next) {
    if (JSON.stringify(rows.get(message.id)) === JSON.stringify(message)) continue;
    rows.set(message.id, message);
    changed = true;
  }
  if (!changed) return current;
  return [...rows.values()].sort((a, b) => {
    const left = BigInt(a.sequence), right = BigInt(b.sequence);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

/** Only follow at the actual end; reading a few pixels above it is still reading. */
export function fieldChatAtEnd(log: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean {
  return log.scrollHeight - log.scrollTop - log.clientHeight <= 2;
}
