import { runDbMigrations } from './programmatic-prisma';

jest.mock('~/env', () => ({ env: { NODE_ENV: 'test' } }));
jest.mock('~/server/db', () => ({
  db: { $queryRaw: jest.fn(), $executeRawUnsafe: jest.fn(), $transaction: jest.fn() },
}));

const { db } = jest.requireMock<{
  db: { $queryRaw: jest.Mock; $executeRawUnsafe: jest.Mock; $transaction: jest.Mock };
}>('~/server/db');

describe('packaged migration runner', () => {
  it('stops before any writes if a previous Prisma deployment was interrupted', async () => {
    const name = '20261101130000_date_only_recurrence';
    db.$queryRaw.mockResolvedValueOnce([{ exists: true }]).mockResolvedValueOnce([
      { migration_name: '20240224010302_init', finished_at: new Date(), rolled_back_at: null },
      { migration_name: name, finished_at: null, rolled_back_at: null },
    ]);

    await expect(runDbMigrations()).rejects.toThrow(`Incomplete Prisma migration ${name}`);
    expect(db.$executeRawUnsafe).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
