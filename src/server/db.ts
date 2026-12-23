import { PrismaClient } from '@prisma/client';

import { env } from '~/env';
import { createDatabaseAdapter } from './databaseAdapter';

// oxlint-disable-next-line no-shadow-restricted-names
declare namespace globalThis {
  // oxlint-disable-next-line no-unused-vars
  let prisma: PrismaClient | undefined;
}

export const db =
  globalThis.prisma ??
  (await (async () => {
    const prisma = new PrismaClient({
      adapter: createDatabaseAdapter(env.DATABASE_URL),
      // Prisma can include supplied values in query errors. Keep diagnostics at the call site.
      log: 'development' === env.NODE_ENV ? ['warn'] : [],
    });
    return prisma;
  })());

if ('production' !== env.NODE_ENV) {
  globalThis.prisma = db;
}
