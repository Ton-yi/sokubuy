/** Old and new databases can serve traffic during a rolling deployment. */
export function isConflictCode(code: unknown): code is 'PT409' | '40001' {
  return code === 'PT409' || code === '40001';
}
