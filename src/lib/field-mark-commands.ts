export type FieldMarkCommand = { id: string; label: string; template: string };
export type FieldMarkCommandScope = 'personal' | 'shared';
export type FieldMarkCommandSet = { revision: string | null; items: FieldMarkCommand[] };
export type FieldMarkCommandSnapshot = { personal: FieldMarkCommandSet; shared: FieldMarkCommandSet; canManage: boolean };

export const defaultFieldMarkCommands: readonly FieldMarkCommand[] = [
  { id: 'default-come', label: '速至', template: '快到这里' },
  { id: 'default-skip', label: '别来', template: '这里不用买了' },
  { id: 'default-note', label: '注意', template: '注意这里' },
  { id: 'default-change', label: '有变', template: '这个{q}改一下' },
];

export function expandFieldMarkCommand(template: string) {
  const first = template.indexOf('{q}');
  return { text: template.split('{q}').join(''), caret: first < 0 ? template.length : first };
}

export function validateFieldMarkCommands(items: readonly FieldMarkCommand[]): void {
  if (items.length > 100) throw new Error('每组最多可保存 100 条快捷指令。');
  const ids = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(item.id) || ids.has(item.id)) throw new Error('快捷指令标识无效或重复。');
    ids.add(item.id);
    if (typeof item.label !== 'string' || !item.label.trim() || Array.from(item.label).length > 80 || /[\u0000-\u001F\u007F]/u.test(item.label)) {
      throw new Error('请填写 1 至 80 字的指令名称。');
    }
    if (typeof item.template !== 'string' || !item.template.trim() || Array.from(item.template).length > 2000) {
      throw new Error('请填写 1 至 2000 字的具体字段。');
    }
  }
}

export function parseFieldMarkCommandSnapshot(raw: unknown): FieldMarkCommandSnapshot {
  if (!raw || typeof raw !== 'object' || !('canManage' in raw) || typeof raw.canManage !== 'boolean') throw new Error('无法读取快捷指令。');
  function parseSet(value: unknown, scope: FieldMarkCommandScope): FieldMarkCommandSet {
    if (value === null) return { revision: null, items: scope === 'shared' ? [...defaultFieldMarkCommands] : [] };
    if (!value || typeof value !== 'object' || !('revision' in value) || typeof value.revision !== 'string' || !/^[1-9]\d*$/.test(value.revision) ||
      !('items' in value) || !Array.isArray(value.items)) throw new Error('无法读取快捷指令。');
    validateFieldMarkCommands(value.items);
    return { revision: value.revision, items: value.items.map(({ id, label, template }) => ({ id, label, template })) };
  }
  return {
    canManage: raw.canManage,
    shared: parseSet('shared' in raw ? raw.shared : undefined, 'shared'),
    personal: parseSet('personal' in raw ? raw.personal : undefined, 'personal'),
  };
}

export function availableFieldMarkCommands(snapshot: FieldMarkCommandSnapshot): FieldMarkCommand[] {
  // The two independently editable sets can contain the same id. Keep both usable as React keys.
  return (['shared', 'personal'] as const).flatMap(scope =>
    snapshot[scope].items.map(item => ({ ...item, id: scope + ':' + item.id })));
}
