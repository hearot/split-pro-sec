import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { migrationSql, migrationStatements } from './recurrenceMigration';

const original = '20261101130000_date_only_recurrence';
const fix = '20261223110000_scoped_cron_timezone';
const read = (name: string) =>
  readFileSync(join(process.cwd(), 'prisma', 'migrations', name, 'migration.sql'), 'utf8');

describe('scoped pg_cron calendar migrations', () => {
  it('only adapts the known upstream migration, before its backfill can read a protected GUC', () => {
    const sql = read(original).replaceAll('\r\n', '\n');
    const statements = migrationStatements(original, sql);
    expect(statements).toHaveLength(4);
    expect(statements[0]).toContain('ADD COLUMN "lastOccurrenceDate"');
    expect(statements[1]).toContain('UPDATE cron.job');
    expect(statements[2]).toContain("current_setting('splitpro.cron_timezone')");
    expect(statements[3]).toContain("current_setting('splitpro.cron_timezone')");
    expect(statements.join('')).not.toContain("current_setting('cron.timezone'");
    expect(migrationStatements(original, sql.replaceAll('\n', '\r\n'))).toEqual(statements);
    expect(migrationSql('other_migration', sql)).toBe(sql);
    expect(() => migrationSql(original, `${sql}-- changed`)).toThrow('Review the date-only');
  });

  it('keeps the two complete function bodies together on upgrades from 2.2.0', () => {
    const statements = migrationStatements(fix, read(fix));
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain('CREATE FUNCTION public.splitpro_cron_timezone()');
    expect(statements[1]).toContain('CREATE OR REPLACE FUNCTION public.duplicate_expense');
    expect(statements[1]).toContain('calendar_zone TEXT := public.splitpro_cron_timezone()');
    expect(statements.join('')).not.toMatch(/SECURITY DEFINER|pg_read_all_settings/i);
  });
});
