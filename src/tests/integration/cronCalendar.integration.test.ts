import { type Prisma } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { migrationStatements } from '~/migrations/recurrenceMigration';
import {
  getRecurrenceTimeZone,
  reconcileRecurrenceSchedules,
} from '~/server/api/services/recurrenceScheduleService';

import { db } from './database';
import { testScenario } from './factories';
import { callerFor } from './trpc';

const original = '20261101130000_date_only_recurrence';
const fix = '20261223110000_scoped_cron_timezone';
const read = (name: string) =>
  readFileSync(join(process.cwd(), 'prisma', 'migrations', name, 'migration.sql'), 'utf8');

const apply = async (tx: Prisma.TransactionClient, name: string) => {
  for (const statement of migrationStatements(name, read(name))) {
    // oxlint-disable-next-line no-await-in-loop -- Each DDL statement depends on the preceding one.
    await tx.$executeRawUnsafe(statement);
  }
};

// The integration harness owns a disposable cluster with existing application objects.
// Roll back the temporary role and its grants with each transaction.
const withRestrictedRole = async (run: (tx: Prisma.TransactionClient) => Promise<void>) => {
  const rollback = new Error('Roll back the role and schema changes');
  try {
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`CREATE ROLE splitpro_calendar_test NOLOGIN`;
      await tx.$executeRaw`GRANT USAGE, CREATE ON SCHEMA public TO splitpro_calendar_test`;
      await tx.$executeRaw`GRANT USAGE ON SCHEMA cron TO splitpro_calendar_test`;
      await tx.$executeRaw`GRANT SELECT, REFERENCES (jobid), UPDATE (schedule)
        ON cron.job TO splitpro_calendar_test`;
      await tx.$executeRaw`GRANT EXECUTE ON FUNCTION
        cron.alter_job(bigint, text, text, text, text, boolean) TO splitpro_calendar_test`;
      await tx.$executeRaw`GRANT SELECT, INSERT ON "Expense", "ExpenseParticipant"
        TO splitpro_calendar_test`;
      await tx.$executeRaw`GRANT SELECT, UPDATE ("hiddenFriendIds") ON "User"
        TO splitpro_calendar_test`;
      await tx.$executeRaw`ALTER TABLE "ExpenseRecurrence" OWNER TO splitpro_calendar_test`;
      await tx.$executeRaw`ALTER FUNCTION public.duplicate_expense_with_participants(uuid)
        OWNER TO splitpro_calendar_test`;
      await tx.$executeRaw`ALTER FUNCTION public.splitpro_cron_timezone()
        OWNER TO splitpro_calendar_test`;
      await tx.$executeRaw`UPDATE cron.job SET username = 'splitpro_calendar_test'`;
      await tx.$executeRaw`SET LOCAL ROLE splitpro_calendar_test`;
      const [role] = await tx.$queryRaw<[{ privileged: boolean }]>`
        SELECT pg_has_role(current_user, 'pg_read_all_settings', 'USAGE') AS privileged
      `;
      expect(role.privileged).toBe(false);
      await run(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) {
      throw error;
    }
  }
};

describe('restricted pg_cron role', () => {
  it('rejects a missing calendar on a new database before a job can be created', async () => {
    await expect(
      withRestrictedRole(async (tx) => {
        await tx.$executeRaw`SET LOCAL splitpro.cron_timezone = ''`;
        await getRecurrenceTimeZone(tx);
      }),
    ).rejects.toThrow('Set splitpro.cron_timezone');
  });

  it.each(['owner', 'database'])('rejects a restored job with the wrong %s', async (field) => {
    const { owner, input } = await testScenario();
    await callerFor(owner.id).expense.addOrEditExpense({ ...input, cronExpression: '0 0 1 1 *' });
    const { jobId } = await db.expenseRecurrence.findFirstOrThrow();
    if ('owner' === field) {
      await db.$executeRaw`UPDATE cron.job SET username = 'legacy_owner' WHERE jobid = ${jobId}`;
    } else {
      await db.$executeRaw`UPDATE cron.job SET database = 'legacy_db' WHERE jobid = ${jobId}`;
    }

    await expect(reconcileRecurrenceSchedules()).rejects.toThrow('Check its owner and database');
  });

  it.each(['empty', 'before date-only', '2.2.0'])('upgrades the %s schema', async (version) => {
    const { owner, input } = await testScenario();
    const caller = callerFor(owner.id);
    const [template] =
      'empty' === version
        ? []
        : await caller.expense.addOrEditExpense({
            ...input,
            expenseDate: new Date('2000-01-01T22:30:00Z'),
            cronExpression: '0 0 1 1 *',
          });
    await withRestrictedRole(async (tx) => {
      // Simulate the setting copied by the administrator. The UTC date above crosses midnight.
      await tx.$executeRaw`SET LOCAL splitpro.cron_timezone = 'Asia/Tokyo'`;
      await tx.$executeRaw`DROP FUNCTION public.splitpro_cron_timezone()`;
      if ('2.2.0' === version) {
        // The original function is already present in an upstream dump.
        const upstream = read(original).replaceAll('\r\n', '\n');
        await tx.$executeRawUnsafe(upstream.slice(upstream.indexOf('CREATE OR REPLACE FUNCTION')));
      } else {
        await tx.$executeRaw`ALTER TABLE "ExpenseRecurrence" DROP COLUMN "lastOccurrenceDate"`;
        await apply(tx, original);
      }
      await apply(tx, fix);
      expect(await getRecurrenceTimeZone(tx)).toBe('Asia/Tokyo');
      if (!template) {
        return;
      }
      const rule = await tx.expenseRecurrence.findFirstOrThrow();
      if ('before date-only' === version) {
        expect(rule.lastOccurrenceDate?.toISOString()).toBe('2000-01-02T00:00:00.000Z');
      }
      await tx.$executeRaw`SELECT cron.alter_job(${rule.jobId}, schedule := '15 2 1 1 *')`;
      expect((await tx.job.findFirstOrThrow()).schedule).toBe('15 2 1 1 *');
      const duplicate = () => tx.$queryRaw<[{ id: string | null }]>`
        SELECT public.duplicate_expense_with_participants(${template.id}::uuid)::text AS id
      `;
      expect((await duplicate())[0].id).toBeTruthy();
      expect((await duplicate())[0].id).toBeNull();
    });
  });
});
