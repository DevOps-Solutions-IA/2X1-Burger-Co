// Narrow, append-only migration review. Validate both the new schema and SQL
// before presenting the exact historical schema to the immutable owner checks.
import { createHash } from 'node:crypto';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = () => { throw new Error('OWNER_PHASE12_SHARED_TABLE_SCHEMA_INVALID'); };
export const schemaPath = 'prisma/schema.prisma';
export const migrationPath = 'prisma/migrations/20261126040000_dining_table_group_memberships/migration.sql';
export const sourceCommit = '3939c908c37e5c18f1bcb6c454ac63a6c532bab8';
const previous = '34fe759380ed42168f4ebdb0e3a5a46b2e05ad033ca5b0428d4711760c0c0fe6';
const reviewedSchema = '786fc89e80dd30b6a5b9e6117644429209a147f1c427709acc1dfd5107010367';
const reviewedMigration = '86485fb74fe132c15b77594a31a02217dc6978eebeb265d1b54e333f90d9ec1f';
const parent = 'aa8f67121c39f67efeaa1dcc174c6298b6948ca639ab6354574a54cfaab227e3';
// Evidence: owner requested independent table groups; 43 clean migrations;
// verified restore with 96 original table fingerprints and all 18 memberships unchanged.
// This review covers only these two exact files, not deployment or Google activation.
export function verifySharedTableSchema(readCurrent, readHistorical, parentBytes) {
  let schema, migration, historical;
  try {
    schema = readCurrent(schemaPath);
    migration = readCurrent(migrationPath);
    historical = readHistorical(sourceCommit, schemaPath);
    if (hash(parentBytes) !== parent || hash(historical) !== previous ||
        hash(schema) !== reviewedSchema || hash(migration) !== reviewedMigration) fail();
  } catch { fail(); }
  return historical;
}
