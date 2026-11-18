import type { FieldChatMessage } from './field-chat.ts';

export function endsAuthorGroup(messages: readonly { authorId: string }[], index: number) {
  const message = messages[index];
  return !!message && messages[index + 1]?.authorId !== message.authorId;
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
