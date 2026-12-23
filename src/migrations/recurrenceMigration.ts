import { createHash } from 'node:crypto';

// The backfill runs before the migration that replaces the recurring expense function.
// Keep the published file and its Prisma checksum intact.
const DATE_ONLY_MIGRATION = '20261101130000_date_only_recurrence';
const DATE_ONLY_SHA256 = '754badf5f3cf04aa8ca1fb0e9b5d3de1d8fa4b784e66f23a45120211ca511cb8';

// Ordinary roles cannot see superuser-only entries in pg_settings.
// The administrator copies just the calendar zone at setup.
// Fail if missing to avoid shifting dates to UTC on a non-UTC instance.
const calendarZone = `coalesce(
      (SELECT setting FROM pg_catalog.pg_settings WHERE name = 'cron.timezone'),
      pg_catalog.current_setting('splitpro.cron_timezone')
    )`;

export const migrationSql = (name: string, sql: string): string => {
  const normalized = sql.replaceAll('\r\n', '\n');
  if (DATE_ONLY_MIGRATION !== name) {
    return normalized;
  }
  if (DATE_ONLY_SHA256 !== createHash('sha256').update(normalized).digest('hex')) {
    throw new Error('Review the date-only recurrence migration before applying compatibility SQL');
  }
  return normalized
    .replace('DATE;\nUPDATE cron.job', 'DATE;\n\nUPDATE cron.job')
    .replaceAll("coalesce(current_setting('cron.timezone', true), 'UTC')", calendarZone);
};

// Keep the runner's blank-line convention. Function bodies also contain semicolons.
export const migrationStatements = (name: string, sql: string) =>
  migrationSql(name, sql)
    .split(';\n\n')
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt.length > 0)
    .map((stmt) => (stmt.endsWith(';') ? stmt : `${stmt};`));
