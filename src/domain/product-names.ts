/** Must stay identical to PostgreSQL `private.normalize_product_name(text)`. */
export function normalizeProductName(value: string): string {
  const normalized = value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
  return normalized || value;
}
