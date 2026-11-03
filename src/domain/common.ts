export class DomainError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.name = 'DomainError'; this.code = code; }
}
export function assertDomain(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new DomainError(code, message);
}
export function integer(value: number, label: string, minimum = 0): number {
  assertDomain(Number.isSafeInteger(value) && value >= minimum, 'INVALID_INTEGER', `${label}必须是大于等于 ${minimum} 的安全整数。`);
  return value;
}
export function nonempty(value: string, label: string): string {
  assertDomain(typeof value === 'string' && value.trim().length > 0 && value.length <= 500, 'INVALID_TEXT', `${label}不能为空且不能超过 500 字。`);
  return value;
}
export function timestamp(value: string): string {
  assertDomain(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) && Number.isFinite(Date.parse(value)), 'INVALID_TIME', '时间必须是有效的 UTC ISO 时间。');
  const canonical = new Date(value).toISOString();
  assertDomain(canonical === value || canonical.replace('.000Z', 'Z') === value, 'INVALID_TIME', '日期或时间不存在。');
  return value;
}
/** Copies before freezing so caller-owned drafts are never frozen or retained by reference. */
export function frozenCopy<T>(value: T): T {
  const copy = structuredClone(value);
  const freeze = (item: unknown): void => {
    if (item && typeof item === 'object' && !Object.isFrozen(item)) {
      for (const child of Object.values(item)) freeze(child);
      Object.freeze(item);
    }
  };
  freeze(copy);
  return copy;
}
/** Stable full-payload comparison, not a lossy/non-cryptographic hash. Undefined optionals are absent. */
export function canonicalPayload(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalPayload).join(',')}]`;
  return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${canonicalPayload(v)}`).join(',')}}`;
}
