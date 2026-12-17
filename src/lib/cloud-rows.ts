export async function readCloudRows<Row>(
  page: (from: number, to: number) => PromiseLike<{ data: Row[] | null; count: number | null; error: unknown }>,
  errorMessage: string,
  changedMessage = errorMessage,
): Promise<Row[]> {
  const rows: Row[] = [];
  let expected: number | null = null;
  do {
    const result = await page(rows.length, rows.length + 499);
    if (result.error || !result.data || result.count === null) throw new Error(errorMessage);
    expected ??= result.count;
    rows.push(...result.data);
    if (result.count !== expected || rows.length > expected || (!result.data.length && rows.length < expected)) {
      throw new Error(changedMessage);
    }
  } while (rows.length < expected);
  return rows;
}

export async function readCloudRowsUncounted<Row>(
  page: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: unknown }>,
  errorMessage: string,
  pageSize = 500,
): Promise<Row[]> {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new RangeError('Invalid page size.');
  const rows: Row[] = [];
  for (;;) {
    const result = await page(rows.length, rows.length + pageSize - 1);
    if (result.error || !result.data) throw new Error(errorMessage);
    rows.push(...result.data);
    if (result.data.length < pageSize) return rows;
  }
}
