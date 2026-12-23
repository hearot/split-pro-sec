import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';

import { env } from '~/env';
import { db } from '~/server/db';
import { sendSignUpEmail } from './mailer';

interface RateLimit {
  result: 'limited';
  retryAfter: number;
}
type Result = 'ok' | 'invalid' | 'unavailable' | RateLimit;
type Consumption =
  | { result: 'ok'; userId: number | null; accountEmail: string }
  | { result: 'invalid' | 'unavailable' }
  | RateLimit;
type Transaction = Prisma.TransactionClient;
interface RequestIdentity {
  addressKey: string;
  userId: number | null;
  requestId: string;
}
interface UserRow {
  id: number;
  email: string;
  deletedAt: Date | null;
  preferredLanguage: string;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LIFETIME = 10 * 60 * 1000;
const MAX_ADDRESSES = 10_000;
const SEND = { hour: 3, day: 6 };
const VERIFY = { hour: 10, day: 30 };
const emailSchema = z.email().max(254);

const verificationKey = () => {
  const key = env.VERIFICATION_KEY;
  if (!key || 32 > Buffer.byteLength(key.trim()) || key === env.NEXTAUTH_SECRET) {
    return null;
  }
  return key;
};

export function normalizeEmail(value: string): string | null {
  if ('string' !== typeof value || !/^[ -~]+$/.test(value)) {
    return null;
  }
  const parsed = emailSchema.safeParse(value.trim().toLowerCase());
  return parsed.success ? parsed.data : null;
}

// Keep the quota identity stable across verification key rotations. It is not a credential.
const addressKeyFor = (email: string) => createHash('sha256').update(email).digest('hex');

const digest = (
  key: string,
  { addressKey, userId, requestId }: RequestIdentity,
  kind: 'code' | 'link',
  value: string,
) =>
  createHmac('sha256', key)
    .update(JSON.stringify([kind, addressKey, userId, requestId, value]))
    .digest();

const databaseTime = async (tx: Transaction) => {
  // Prisma exposes timestamps as milliseconds. Keep boundary events through the entire last ms.
  const [row] = await tx.$queryRaw<{ now: Date }[]>`
    SELECT date_trunc('milliseconds', clock_timestamp()) AS "now"
  `;
  if (!row) {
    throw new Error('Database clock unavailable');
  }
  return row.now;
};

// Serialize even the first request for a new address, when there is no user or challenge to lock.
// FOR UPDATE also orders this transaction against deletion or a change of account identity.
const lockAddress = async (tx: Transaction, email: string) => {
  const addressKey = addressKeyFor(email);
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${addressKey}, 0))::text`;
  // Legacy imports may differ in case or contain padding. Never guess between two owners.
  const [user, duplicate] = await tx.$queryRaw<UserRow[]>`
    SELECT id, email, "deletedAt", "preferredLanguage" FROM "User"
    WHERE lower(btrim(email) COLLATE "C") = ${email}
    ORDER BY id LIMIT 2 FOR UPDATE
  `;
  if (duplicate || user?.deletedAt || (!user && (env.DISABLE_EMAIL_SIGNUP || env.INVITE_ONLY))) {
    return null;
  }
  // Use wall time after the lock, not the transaction start time before the wait.
  return {
    addressKey,
    userId: user?.id ?? null,
    accountEmail: user?.email ?? email,
    preferredLanguage: user?.preferredLanguage,
    now: await databaseTime(tx),
  };
};

const reserve = async (
  tx: Transaction,
  { addressKey, userId, now }: { addressKey: string; userId: number | null; now: Date },
  isSend: boolean,
) => {
  const dayAgo = new Date(now.getTime() - DAY);
  const hourAgo = new Date(now.getTime() - HOUR);
  const limit = isSend ? SEND : VERIFY;
  const events = await tx.emailVerificationEvent.findMany({
    where: { addressKey, isSend, occurredAt: { gte: dayAgo } },
    select: { occurredAt: true },
    orderBy: { occurredAt: 'desc' },
    take: limit.day,
  });
  const hourly = events[limit.hour - 1]?.occurredAt;
  const daily = events[limit.day - 1]?.occurredAt;
  if (daily || (hourly && hourly >= hourAgo)) {
    // Both windows must have a free slot. Events at the exact boundary still count.
    const reset = Math.max(hourly ? hourly.getTime() + HOUR : 0, daily ? daily.getTime() + DAY : 0);
    return {
      result: 'limited' as const,
      retryAfter: Math.ceil((reset + 1 - now.getTime()) / 1000),
    };
  }

  if (isSend && 0 === events.length) {
    // Only first sends need the global admission lock. Never evict another address's limits.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(58432, 1)::text`;
    const [active] = await tx.$queryRaw<{ count: number }[]>`
      SELECT COUNT(DISTINCT "addressKey")::int AS count FROM "EmailVerificationEvent"
      WHERE "isSend" AND "occurredAt" >= ${dayAgo}
    `;
    if (!active || active.count >= MAX_ADDRESSES) {
      throw new Error('Email verification capacity reached');
    }
  }
  if (isSend) {
    // Bound retention even when this server runs continuously without a restart.
    await tx.emailVerificationEvent.deleteMany({ where: { occurredAt: { lt: dayAgo } } });
    await tx.emailVerification.deleteMany({ where: { expiresAt: { lte: now } } });
  }
  if (null !== userId) {
    // A row lock alone leaves a concurrent SERIALIZABLE deletion on its old snapshot.
    // Give the user a new row version so deleteAccount retries and sees this event.
    await tx.$executeRaw`UPDATE "User" SET email = email WHERE id = ${userId}`;
  }
  await tx.emailVerificationEvent.create({ data: { addressKey, isSend, occurredAt: now } });
  return null;
};

export async function requestEmailVerification(
  email: string,
  callbackUrl: string,
  language = 'en',
): Promise<Result> {
  const address = normalizeEmail(email);
  if (!address) {
    return 'invalid';
  }
  const key = verificationKey();
  if (!key) {
    return 'unavailable';
  }

  try {
    const url = new URL('/auth/signin', env.NEXTAUTH_URL);
    const target = URL.parse(callbackUrl || '/', url.origin);
    if (!target || target.origin !== url.origin || target.pathname.startsWith('//')) {
      return 'invalid';
    }

    const pending = await db.$transaction(async (tx) => {
      const account = await lockAddress(tx, address);
      if (!account) {
        // Do not reveal whether the account is missing, ambiguous or ineligible.
        return 'ok' as const;
      }
      const { addressKey, userId, now } = account;
      const limit = await reserve(tx, account, true);
      if (limit) {
        return limit;
      }

      const code = String(randomInt(100_000_000)).padStart(8, '0');
      const token = randomBytes(32).toString('base64url');
      const identity = { addressKey, userId, requestId: randomUUID() };
      const challenge = {
        ...identity,
        codeMac: digest(key, identity, 'code', code),
        linkMac: digest(key, identity, 'link', token),
        expiresAt: new Date(now.getTime() + LIFETIME),
      };
      await tx.emailVerification.upsert({
        where: { addressKey },
        create: challenge,
        update: challenge,
      });
      return {
        identity,
        token,
        code,
        language: account.preferredLanguage || ('it' === language ? 'it' : 'en'),
      };
    });
    if ('string' === typeof pending || 'retryAfter' in pending) {
      return pending;
    }

    // Never hold database locks while waiting for SMTP.
    // A late failure revokes only its own pair and still counts toward the sending quota.
    url.hash = new URLSearchParams({
      email: address,
      token: pending.token,
      callbackUrl: target.pathname + target.search + target.hash,
    }).toString();
    const sent = await sendSignUpEmail(address, url.href, pending.code, pending.language).catch(
      () => false,
    );
    if (!sent) {
      await db.emailVerification.deleteMany({ where: pending.identity });
      return 'unavailable';
    }
    return 'ok';
  } catch {
    return 'unavailable';
  }
}

export async function consumeEmailVerification(
  email: string,
  credential: string,
): Promise<Consumption> {
  const address = normalizeEmail(email);
  if (!address || 'string' !== typeof credential) {
    return { result: 'invalid' };
  }
  const key = verificationKey();
  if (!key) {
    return { result: 'unavailable' };
  }

  try {
    return await db.$transaction(async (tx): Promise<Consumption> => {
      const account = await lockAddress(tx, address);
      if (!account) {
        return { result: 'invalid' };
      }
      const { addressKey, userId, now } = account;
      const pair = await tx.emailVerification.findUnique({ where: { addressKey } });
      if (!pair || pair.expiresAt <= now || pair.userId !== userId) {
        return { result: 'invalid' };
      }
      const limit = await reserve(tx, account, false);
      if (limit) {
        return limit;
      }
      // Return instead of throwing on a mismatch so the failed attempt commits.
      const isCode = /^[0-9]{8}$/.test(credential);
      if (!isCode && !/^[A-Za-z0-9_-]{43}$/.test(credential)) {
        return { result: 'invalid' };
      }
      const expected = isCode ? pair.codeMac : pair.linkMac;
      const actual = digest(key, pair, isCode ? 'code' : 'link', credential);
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        return { result: 'invalid' };
      }
      const { count } = await tx.emailVerification.deleteMany({
        where: { addressKey, requestId: pair.requestId },
      });
      return 1 === count
        ? { result: 'ok', userId, accountEmail: account.accountEmail }
        : { result: 'invalid' };
    });
  } catch {
    return { result: 'unavailable' };
  }
}

// Called in the same transaction that anonymizes the account.
export async function deleteEmailVerifications(tx: Transaction, email: string): Promise<void> {
  const addressKey = addressKeyFor(email.trim().toLowerCase());
  await tx.emailVerification.deleteMany({ where: { addressKey } });
  await tx.emailVerificationEvent.deleteMany({ where: { addressKey } });
}

// Single-instance startup barrier. A failed revocation must fail startup.
export async function invalidateEmailVerifications(): Promise<void> {
  await db.$transaction(async (tx) => {
    const now = await databaseTime(tx);
    await tx.verificationToken.deleteMany();
    await tx.emailVerification.deleteMany();
    await tx.emailVerificationEvent.deleteMany({
      where: { occurredAt: { lt: new Date(now.getTime() - DAY) } },
    });
  });
}
