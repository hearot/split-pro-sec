import { env } from '~/env';
import { deleteAccount } from '~/server/api/services/deleteAccount';
import { db as serviceDb } from '~/server/db';
import {
  consumeEmailVerification,
  invalidateEmailVerifications,
  requestEmailVerification,
} from '~/server/emailVerification';
import { sendSignUpEmail } from '~/server/mailer';
import { createDatabaseUser } from '~/tests/helpers/databaseFactories';

import { type createConcurrentClient, db } from './database';

jest.mock('~/server/db', () => ({
  db: jest
    .requireActual<{ createConcurrentClient: typeof createConcurrentClient }>('./database')
    .createConcurrentClient(),
}));
jest.mock('~/env', () => ({
  env: {
    DISABLE_EMAIL_SIGNUP: true,
    INVITE_ONLY: false,
    NEXTAUTH_URL: 'https://split.example.test',
    VERIFICATION_KEY: 'x'.repeat(32),
  },
}));
jest.mock('~/server/mailer', () => ({ sendSignUpEmail: jest.fn() }));

const address = 'owner@example.test';
const other = 'friend@example.test';
const mail = jest.mocked(sendSignUpEmail);
const ask = async (email = address) => {
  const result = await requestEmailVerification(email, '/balances');
  if ('object' === typeof result) {
    expect(result.retryAfter).toBeGreaterThan(0);
    return result.result;
  }
  return result;
};
const verify = async (value: string) => (await consumeEmailVerification(address, value)).result;
const message = (index = 0) => {
  const [, link, code] = mail.mock.calls[index]!;
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get('token')!;
  return { code, token };
};
const attempts = () => db.emailVerificationEvent.count({ where: { isSend: false } });
const sends = () => db.emailVerificationEvent.count({ where: { isSend: true } });
const wrongCode = (code: string) => ('00000000' === code ? '00000001' : '00000000');

beforeEach(async () => {
  Object.assign(env, { DISABLE_EMAIL_SIGNUP: true, INVITE_ONLY: false });
  mail.mockReset().mockResolvedValue(true);
  await createDatabaseUser(db, { email: address });
});
afterAll(() => serviceDb.$disconnect());

describe('registration policy', () => {
  it('does not send, register or allocate storage for unknown addresses when closed', async () => {
    expect(await ask(other)).toBe('ok');
    Object.assign(env, { DISABLE_EMAIL_SIGNUP: false, INVITE_ONLY: true });
    expect(await ask(other)).toBe('ok');
    expect(mail).not.toHaveBeenCalled();
    expect(await db.user.count()).toBe(1);
    expect(await sends()).toBe(0);
    expect(await db.emailVerification.count()).toBe(0);
  });

  it('leaves signup to NextAuth and rechecks eligibility at verification', async () => {
    Object.assign(env, { DISABLE_EMAIL_SIGNUP: false });
    expect(await requestEmailVerification(other.toUpperCase(), '/balances', 'it')).toBe('ok');
    expect(mail.mock.calls[0]![3]).toBe('it');
    expect(await consumeEmailVerification(other, message().code)).toEqual({
      result: 'ok',
      userId: null,
      accountEmail: other,
    });
    expect(await db.user.count()).toBe(1);
    expect(await ask(other)).toBe('ok');
    Object.assign(env, { DISABLE_EMAIL_SIGNUP: true });
    expect(await consumeEmailVerification(other, message(1).token)).toEqual({ result: 'invalid' });
    await createDatabaseUser(db, { email: other });
    expect(await consumeEmailVerification(other, message(1).token)).toEqual({ result: 'invalid' });
  });

  it('resolves one legacy address without changing its identity or creating a user', async () => {
    const accountEmail = ' Owner@Example.Test  ';
    const user = await db.user.update({
      where: { email: address },
      data: { email: accountEmail, preferredLanguage: '' },
    });
    expect(await requestEmailVerification(address, '/balances', 'it')).toBe('ok');
    expect(mail.mock.calls[0]![0]).toBe(address);
    expect(mail.mock.calls[0]![3]).toBe('it');
    expect(await consumeEmailVerification(address.toUpperCase(), message().token)).toEqual({
      result: 'ok',
      userId: user.id,
      accountEmail,
    });
    expect(await db.user.findMany({ select: { id: true, email: true } })).toEqual([
      { id: user.id, email: accountEmail },
    ]);
  });

  it.each([true, false])(
    'does not choose between legacy duplicates (signup disabled %s)',
    async (disabled) => {
      Object.assign(env, { DISABLE_EMAIL_SIGNUP: disabled });
      expect(await ask()).toBe('ok');
      await createDatabaseUser(db, { email: '  OWNER@example.test ' });
      expect(await ask()).toBe('ok');
      expect(mail).toHaveBeenCalledTimes(1);
      expect(await verify(message().code)).toBe('invalid');
      expect(await db.user.count()).toBe(2);
      expect(await sends()).toBe(1);
      expect(await attempts()).toBe(0);
    },
  );

  it('removes pending pairs and quotas when an account is anonymized', async () => {
    const user = await db.user.findUniqueOrThrow({ where: { email: address } });
    expect(await ask()).toBe('ok');
    expect(await verify(wrongCode(message().code))).toBe('invalid');
    await deleteAccount(db, user.id);
    expect(await db.emailVerification.count()).toBe(0);
    expect(await db.emailVerificationEvent.count()).toBe(0);
    await createDatabaseUser(db, { email: address });
    expect(await verify(message().token)).toBe('invalid');
  });
});

describe('single-use sign-in', () => {
  it('keeps only keyed digests and expires the pair ten minutes after issuance', async () => {
    await db.user.update({ where: { email: address }, data: { preferredLanguage: 'it' } });
    expect(await ask()).toBe('ok');
    expect(mail.mock.calls[0]![3]).toBe('it');
    const pair = await db.emailVerification.findFirstOrThrow();
    const event = await db.emailVerificationEvent.findFirstOrThrow();
    expect(pair.codeMac).toHaveLength(32);
    expect(pair.linkMac).toHaveLength(32);
    expect(pair.codeMac).not.toEqual(pair.linkMac);
    expect(Buffer.from(pair.linkMac).toString('base64url')).not.toBe(message().token);
    expect(pair.expiresAt.getTime() - event.occurredAt.getTime()).toBe(600_000);
    await db.$executeRaw`UPDATE "EmailVerification" SET "expiresAt" = clock_timestamp()`;
    expect(await verify(message().token)).toBe('invalid');
    expect(await verify(message().code)).toBe('invalid');
  });

  it('allows one session across simultaneous code and link redemption', async () => {
    expect(serviceDb).not.toBe(db);
    expect(await ask()).toBe('ok');
    const { code, token } = message();
    const results = await Promise.all([verify(code), verify(token), verify(code), verify(token)]);
    expect(results.filter((value) => 'ok' === value)).toHaveLength(1);
    expect(results.filter((value) => 'invalid' === value)).toHaveLength(3);
    expect(await attempts()).toBe(1);
    expect(await db.emailVerification.count()).toBe(0);
  });

  it('replaces the old pair and rejects both methods after either is consumed', async () => {
    expect(await ask()).toBe('ok');
    expect(await ask()).toBe('ok');
    expect(await verify(message().token)).toBe('invalid');
    expect(await verify(message(1).code)).toBe('ok');
    expect(await verify(message(1).token)).toBe('invalid');
    expect(await ask()).toBe('ok');
    expect(await verify(message(2).token)).toBe('ok');
    expect(await verify(message(2).code)).toBe('invalid');
    expect(await attempts()).toBe(3);
  });

  it('revokes both generations of credentials at startup while keeping live quotas', async () => {
    expect(await ask()).toBe('ok');
    await verify(wrongCode(message().code));
    await db.verificationToken.create({
      data: { identifier: address, token: 'legacy', expires: new Date(Date.now() + 60_000) },
    });
    await invalidateEmailVerifications();
    expect(await db.verificationToken.count()).toBe(0);
    expect(await verify(message().code)).toBe('invalid');
    expect(await verify(message().token)).toBe('invalid');
    expect(await attempts()).toBe(1);
    expect(await sends()).toBe(1);
    expect(await ask()).toBe('ok');
    expect(await verify(message(1).code)).toBe('ok');
  });
});

describe('rolling per-address quotas', () => {
  it('serializes competing sends, shares case variants and leaves the last valid pair intact', async () => {
    const results = await Promise.all([ask(), ask(address.toUpperCase()), ask(), ask()]);
    expect(results.filter((value) => 'ok' === value)).toHaveLength(3);
    expect(results.filter((value) => 'limited' === value)).toHaveLength(1);
    expect(mail).toHaveBeenCalledTimes(3);
    expect(await sends()).toBe(3);
    expect(await db.emailVerification.count()).toBe(1);
    expect(await ask()).toBe('limited');
    expect(await db.emailVerification.count()).toBe(1);
    const friend = await createDatabaseUser(db, { email: other });
    expect(await ask(other)).toBe('ok');
    expect(await consumeEmailVerification(other, message(3).token)).toEqual({
      result: 'ok',
      userId: friend.id,
      accountEmail: other,
    });
  });

  it('enforces ten checks even across workers, resends and restarts', async () => {
    expect(await ask()).toBe('ok');
    const wrong = wrongCode(message().code);
    const results = await Promise.all(Array.from({ length: 12 }, () => verify(wrong)));
    expect(results.filter((value) => 'limited' === value)).toHaveLength(2);
    expect(await attempts()).toBe(10);
    await invalidateEmailVerifications();
    expect(await ask()).toBe('ok');
    expect(await verify(message(1).token)).toBe('limited');
    await db.$executeRaw`UPDATE "EmailVerificationEvent"
      SET "occurredAt" = clock_timestamp() - interval '61 minutes' WHERE NOT "isSend"`;
    expect(await verify(message(1).token)).toBe('ok');
  });

  it('enforces six sends and thirty checks across hourly windows until the next day', async () => {
    const batch = async () => {
      expect(await ask()).toBe('ok');
      expect(await ask()).toBe('ok');
      const wrong = wrongCode(message(mail.mock.calls.length - 1).code);
      const results = await Promise.all(Array.from({ length: 10 }, () => verify(wrong)));
      expect(results.every((value) => 'invalid' === value)).toBe(true);
      await db.$executeRaw`UPDATE "EmailVerificationEvent"
        SET "occurredAt" = "occurredAt" - interval '61 minutes'`;
    };
    await batch();
    await batch();
    await batch();
    expect(await sends()).toBe(6);
    expect(await attempts()).toBe(30);
    expect(await ask()).toBe('limited');
    expect(await verify(message(5).code)).toBe('limited');
    await db.$executeRaw`UPDATE "EmailVerificationEvent"
      SET "occurredAt" = clock_timestamp() - interval '25 hours'`;
    expect(await ask()).toBe('ok');
    expect(await verify(message(6).token)).toBe('ok');
    expect(await sends()).toBe(1);
    expect(await attempts()).toBe(1);
  });
});

describe('mail failures', () => {
  it('charges failed delivery, revokes that pair and rejects the fourth send', async () => {
    mail.mockResolvedValue(false);
    expect(await ask()).toBe('unavailable');
    expect(await verify(message().code)).toBe('invalid');
    expect(await ask()).toBe('unavailable');
    expect(await ask()).toBe('unavailable');
    expect(await ask()).toBe('limited');
    expect(await sends()).toBe(3);
    expect(await db.emailVerification.count()).toBe(0);
  });

  it('commits before SMTP and a late failure cannot remove a newer request', async () => {
    const smtp: { finish?: (ok: boolean) => void; started?: () => void } = {};
    const delivering = new Promise<void>((resolve) => {
      smtp.started = resolve;
    });
    mail.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          smtp.finish = resolve;
          smtp.started!();
        }),
    );
    const first = ask();
    await delivering;
    expect(await sends()).toBe(1);
    expect(await ask()).toBe('ok');
    smtp.finish!(false);
    expect(await first).toBe('unavailable');
    expect(await verify(message(1).token)).toBe('ok');
  });
});
