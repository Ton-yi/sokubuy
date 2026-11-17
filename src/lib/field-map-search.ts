import type { FieldBoothTodo } from './field-booth-todos.ts';
import { normalizeFieldChatBoothCode, type FieldChatBooth } from './field-chat-booths.ts';
import { matchesTaskSearch, taskSearchTerms } from './field-task-search.ts';

function searchableCodes(code: string, aliases: readonly string[] = []) {
  return [code, ...aliases].flatMap(value => {
    const normalized = normalizeFieldChatBoothCode(value);
    const unpadded = normalized.replace(/^([^\d]*?)0+(?=\d)/u, '$1');
    return [normalized, unpadded, normalized.replace(/-/gu, ''), unpadded.replace(/-/gu, '')];
  });
}

function searchableBooth(booth: FieldChatBooth) {
  return [...searchableCodes(booth.code, booth.aliases), booth.boothName, booth.hallName, booth.venueName];
}

export function filterFieldMapBooths(
  groups: readonly FieldBoothTodo[],
  emptyBooths: readonly FieldChatBooth[],
  query: string,
  boothForGroup?: (group: FieldBoothTodo) => FieldChatBooth | undefined,
) {
  const terms = taskSearchTerms(query).map(normalizeFieldChatBoothCode);
  if (!terms.length) return { groups, emptyBooths };
  return {
    groups: groups.filter(group => {
      const booth = boothForGroup?.(group);
      const fields = booth ? searchableBooth(booth) : [];
      return matchesTaskSearch(terms, [...fields, ...group.rows.flatMap(row => [
        ...searchableCodes(row.boothCode, row.joinedBoothCodes), row.boothName, row.itemName,
        row.note, row.boothCustomerNote, row.boothTaskNote?.text, row.hallName, row.venueName,
      ])]);
    }),
    emptyBooths: emptyBooths.filter(booth => matchesTaskSearch(terms, searchableBooth(booth))),
  };
}
