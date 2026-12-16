export type ChatMentionAppendInput = {
  body: string;
  label: string;
  maxLength: number;
};

export type ChatMentionAppendResult = {
  nextText: string;
  inserted: string;
  caret: number;
};

/**
 * Appends `@label ` to the very end of the existing chat draft without
 * overwriting any prior text or active selection. Adds a single separating
 * space when the existing draft does not already end in whitespace.
 */
export function appendChatMentionToEnd(input: ChatMentionAppendInput): ChatMentionAppendResult | null {
  const label = input.label.trim();
  if (!label) return null;
  const { body, maxLength } = input;
  const separator = body.length > 0 && !/\s/u.test(body[body.length - 1]) ? ' ' : '';
  const inserted = `${separator}@${label} `;
  const nextText = body + inserted;
  if (nextText.length > maxLength) return null;
  return {
    nextText,
    inserted,
    caret: nextText.length,
  };
}
