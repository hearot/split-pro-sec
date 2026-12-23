import { env } from '~/env';
import {
  consumeEmailVerification,
  invalidateEmailVerifications,
  normalizeEmail,
  requestEmailVerification,
} from '~/server/emailVerification';
import { sendSignUpEmail } from '~/server/mailer';

jest.mock('~/env', () => ({
  env: {
    DISABLE_EMAIL_SIGNUP: true,
    NEXTAUTH_URL: 'https://split.example.test',
    VERIFICATION_KEY: 'x'.repeat(32),
  },
}));
jest.mock('~/server/db', () => ({ db: { $transaction: jest.fn() } }));
jest.mock('~/server/mailer', () => ({ sendSignUpEmail: jest.fn() }));
jest.mock('node:crypto', () => ({
  ...jest.requireActual<Record<string, unknown>>('node:crypto'),
  randomInt: () => 37,
}));

const address = 'owner@example.test';
const { db } = jest.requireMock<{
  db: { $transaction: jest.Mock<Promise<unknown>, [(tx: unknown) => Promise<unknown>]> };
}>('~/server/db');

const mockDatabase = () => {
  const state = {
    id: 1,
    email: address,
    preferredLanguage: '',
    now: new Date('2026-01-01T00:00:00Z'),
    count: 0,
  };
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([state]),
    $executeRaw: jest.fn(),
    emailVerificationEvent: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
      create: jest.fn(),
    },
    emailVerification: {
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn(),
      upsert: jest.fn<Promise<void>, [{ create: { codeMac: Uint8Array } }]>(),
    },
  };
  db.$transaction.mockImplementation((operation) => operation(tx));
  jest.mocked(sendSignUpEmail).mockResolvedValue(true);
  return { tx, state };
};

describe('normalization for email sign-in', () => {
  it('uses the same address for delivery and quota accounting', () => {
    expect(normalizeEmail(' Owner+One@EXAMPLE.TEST ')).toBe('owner+one@example.test');
  });

  it.each([
    '',
    'owner@',
    'owner@example',
    'owner@example.test,other@example.test',
    'owner@example.test\r\n',
    'Ｏwner@example.test',
    'owner＠example.test',
    `${'a'.repeat(255)}@example.test`,
  ])('rejects invalid or ambiguous sign-in input %#', (input) => {
    expect(normalizeEmail(input)).toBeNull();
  });
});

describe('email sign-in boundaries', () => {
  beforeEach(() => {
    db.$transaction.mockReset();
  });

  it('fails closed without a usable verification key', async () => {
    const key = jest.replaceProperty(env, 'VERIFICATION_KEY', 'x'.repeat(31));
    try {
      expect(await requestEmailVerification(address, '/')).toBe('unavailable');
      expect(await consumeEmailVerification(address, '00000000')).toEqual({
        result: 'unavailable',
      });
      expect(db.$transaction).not.toHaveBeenCalled();
      expect(sendSignUpEmail).not.toHaveBeenCalled();
    } finally {
      key.restore();
    }
  });

  it.each(['https://outside.example/', '//outside.example/', 'https://split.example.test//x'])(
    'rejects a non-local destination before sending any email %#',
    async (url) => {
      expect(await requestEmailVerification(address, url)).toBe('invalid');
      expect(db.$transaction).not.toHaveBeenCalled();
      expect(sendSignUpEmail).not.toHaveBeenCalled();
    },
  );

  it('stops startup on revocation failure and cannot issue or verify offline', async () => {
    db.$transaction.mockRejectedValue(new Error('offline'));
    await expect(invalidateEmailVerifications()).rejects.toThrow('offline');
    expect(await requestEmailVerification(address, '/')).toBe('unavailable');
    expect(await consumeEmailVerification(address, '00000000')).toEqual({ result: 'unavailable' });
    expect(sendSignUpEmail).not.toHaveBeenCalled();
  });

  it('does not send if the transaction fails after preparing the challenge', async () => {
    const { tx } = mockDatabase();
    db.$transaction.mockImplementation(async (operation) => {
      await operation(tx);
      throw new Error('commit failed');
    });
    expect(await requestEmailVerification(address, '/')).toBe('unavailable');
    expect(tx.emailVerification.upsert).toHaveBeenCalledTimes(1);
    expect(sendSignUpEmail).not.toHaveBeenCalled();
  });

  it.each([
    { saved: 'en', language: 'it', expected: 'en' },
    { saved: 'it', language: 'en', expected: 'it' },
    { saved: '', language: 'it', expected: 'it' },
    { saved: '', language: 'unknown', expected: 'en' },
  ])(
    'prefers the saved language and limits fallback to supported mail locales %#',
    async (input) => {
      const { state } = mockDatabase();
      state.preferredLanguage = input.saved;
      expect(await requestEmailVerification(address, '/', input.language)).toBe('ok');
      const [, link, , language] = jest.mocked(sendSignUpEmail).mock.calls[0]!;
      expect(language).toBe(input.expected);
      expect(new URL(link).pathname).toBe('/auth/signin');
    },
  );

  it('refuses a new address without evicting active quota records at capacity', async () => {
    const { tx, state } = mockDatabase();
    state.count = 10_000;
    expect(await requestEmailVerification(address, '/')).toBe('unavailable');
    expect(tx.emailVerificationEvent.deleteMany).not.toHaveBeenCalled();
    expect(sendSignUpEmail).not.toHaveBeenCalled();
  });

  it('keeps events through the last millisecond of the hourly quota', async () => {
    const { tx, state } = mockDatabase();
    const occurredAt = new Date(state.now.getTime() - 3_600_000);
    tx.emailVerificationEvent.findMany.mockResolvedValue(
      Array.from({ length: 3 }, () => ({ occurredAt })),
    );
    expect(await requestEmailVerification(address, '/')).toEqual({
      result: 'limited',
      retryAfter: 1,
    });
    expect(sendSignUpEmail).not.toHaveBeenCalled();
    state.now = new Date(state.now.getTime() + 1);
    expect(await requestEmailVerification(address, '/')).toBe('ok');
  });

  it('uses the later reset when both rolling quotas are exhausted', async () => {
    const { tx, state } = mockDatabase();
    const ages = [10, 20, 40, 100, 120, 180];
    tx.emailVerificationEvent.findMany.mockResolvedValue(
      ages.map((minutes) => ({ occurredAt: new Date(state.now.getTime() - minutes * 60_000) })),
    );
    expect(await requestEmailVerification(address, '/')).toEqual({
      result: 'limited',
      retryAfter: 75_601,
    });
  });

  it.each([
    { age: 599_999, result: 'ok' },
    { age: 600_000, result: 'invalid' },
  ])('checks lifetime with the database clock at $age ms', async ({ age, result }) => {
    const { tx, state } = mockDatabase();
    expect(await requestEmailVerification(address, '/')).toBe('ok');
    const pair = tx.emailVerification.upsert.mock.calls[0]![0].create;
    tx.emailVerification.findUnique.mockResolvedValue(pair);
    state.now = new Date(state.now.getTime() + age);
    expect((await consumeEmailVerification(address, '00000037')).result).toBe(result);
  });

  it('preserves leading zeroes, binds codes to the account and keeps the code out of the URL', async () => {
    const { tx } = mockDatabase();
    const { upsert } = tx.emailVerification;
    const destination = '/balances?group=5';
    const other = 'friend@example.test';
    expect(await requestEmailVerification(address, destination)).toBe('ok');
    expect(await requestEmailVerification(other, destination)).toBe('ok');
    const [recipient, link, code] = jest.mocked(sendSignUpEmail).mock.calls[0]!;
    const url = new URL(link);
    const fragment = new URLSearchParams(url.hash.slice(1));
    expect(recipient).toBe(address);
    expect(url.origin).toBe(env.NEXTAUTH_URL);
    expect(url.pathname).toBe('/auth/signin');
    expect(url.search).toBe('');
    expect(fragment.get('callbackUrl')).toBe(destination);
    expect(fragment.get('email')).toBe(address);
    expect(fragment.get('token')).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    expect(code).toBe('00000037');
    expect([...fragment.values()]).not.toContain(code);
    expect(upsert.mock.calls[0]![0].create.codeMac).not.toEqual(
      upsert.mock.calls[1]![0].create.codeMac,
    );
  });
});
