// Versioned upgrade tests run fixtures against schemas from before the PT409
// migration. Keep the on-disk hosted fixtures strict for the current schema.
export function beforeConflictMigration(verificationSql) {
  return verificationSql.replaceAll("'PT409'", "'40001'");
}
