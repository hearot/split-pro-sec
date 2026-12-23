import cronParser from 'cron-parser';

import { env } from '~/env';
import { cronToBackend } from '~/lib/cron';
import { db } from '~/server/db';

// PostgreSQL resolves the calendar for both previews and the function run by pg_cron.
export const getRecurrenceTimeZone = async (client: Pick<typeof db, '$queryRaw'> = db) => {
  const [setting] = await client.$queryRaw<[{ timeZone: string }]>`
    SELECT public.splitpro_cron_timezone() AS "timeZone"
  `;
  return setting.timeZone;
};

/** Apply the operator's execution time in cron.timezone, preserving calendar fields. */
export const getRecurrenceSchedule = (expression: string): string => {
  const [hour, minute] = env.RECURRENCE_TIME.split(':').map(Number);
  const calendar = cronToBackend(expression).split(' ').slice(2).join(' ');
  return `${minute} ${hour} ${calendar}`;
};

/** Resolve a concrete instant so browser display includes date shifts and DST. */
export const getNextRecurrenceDate = (
  schedule: string,
  timeZone: string,
  currentDate = new Date(),
): Date =>
  cronParser
    .parseExpression(schedule.replaceAll('$', 'L'), { tz: timeZone, currentDate })
    .next()
    .toDate();

/** Reconcile on every startup, including when only runtime configuration changes. */
export const reconcileRecurrenceSchedules = async (): Promise<number> =>
  db.$transaction(async (tx) => {
    // Fail at startup even on an empty installation if the DB lacks a readable calendar.
    await getRecurrenceTimeZone(tx);
    // Lock matching jobs before the outer join. A restored job can be invisible under RLS.
    const jobs = await tx.$queryRaw<{ jobid: bigint; schedule: string | null }[]>`
      WITH owned_jobs AS (
        SELECT j.jobid, j.schedule FROM cron.job j
        JOIN "ExpenseRecurrence" r ON r."jobId" = j.jobid
        WHERE j.username = current_user AND j.database = current_database()
        ORDER BY j.jobid FOR UPDATE OF j
      )
      SELECT r."jobId" AS jobid, j.schedule
      FROM "ExpenseRecurrence" r LEFT JOIN owned_jobs j ON j.jobid = r."jobId"
      ORDER BY r."jobId"
    `;
    const changes = jobs
      .map(({ jobid, schedule }) => {
        if (null === schedule) {
          throw new Error(
            `Missing or inaccessible recurrence job ${jobid}. Check its owner and database.`,
          );
        }
        return { jobid, schedule, desired: getRecurrenceSchedule(schedule) };
      })
      .filter((job) => job.schedule !== job.desired);

    await Promise.all(
      changes.map(
        (job) => tx.$executeRaw`SELECT cron.alter_job(${job.jobid}, schedule := ${job.desired})`,
      ),
    );
    return changes.length;
  });
