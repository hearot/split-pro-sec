import type { NextApiRequest, NextApiResponse } from 'next';
import type { NextAuthOptions } from 'next-auth';

import { env } from '~/env';
import { readEmailForm } from '~/server/emailForm';
import { emailRoute } from '~/server/emailRoute';
import {
  consumeEmailVerification,
  normalizeEmail,
  requestEmailVerification,
} from '~/server/emailVerification';

jest.mock('~/env', () => ({
  env: {
    EMAIL_SERVER_HOST: 'mail.example.test',
    NEXTAUTH_URL: 'https://split.example.test',
    NEXTAUTH_SECRET: 'test-only-secret',
    VERIFICATION_KEY: 'x'.repeat(32),
  },
}));
jest.mock('next-auth', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('~/server/auth', () => ({
  authOptions: { adapter: { getUserByEmail: jest.fn(), createUser: jest.fn() } },
}));
jest.mock('~/server/emailForm', () => ({ readEmailForm: jest.fn() }));
jest.mock('~/server/emailVerification', () => ({
  normalizeEmail: jest.fn(),
  consumeEmailVerification: jest.fn(),
  requestEmailVerification: jest.fn(),
}));

type AuthCall = [NextApiRequest, NextApiResponse, NextAuthOptions];
const nextAuth = jest.requireMock<{ default: jest.Mock<Promise<void>, AuthCall> }>(
  'next-auth',
).default;
const { adapter } = jest.requireMock<{
  authOptions: {
    adapter: {
      getUserByEmail: jest.Mock<Promise<{ id: number } | null>, [string]>;
      createUser: jest.Mock;
    };
  };
}>('~/server/auth').authOptions;
const email = 'owner@example.test';
const form = {
  email: email.toUpperCase(),
  callbackUrl: 'https://split.example.test/balances',
  csrfToken: 'a'.repeat(64),
  token: '00001234',
};

const invoke = async (verify: boolean, method = 'POST') => {
  const req = { method, query: {}, cookies: { NEXT_LOCALE: 'it' } } as unknown as NextApiRequest;
  const res = {
    status: jest.fn().mockReturnThis(),
    setHeader: jest.fn(),
    json: jest.fn(),
    headersSent: false,
  };
  await emailRoute(verify)(req, res as unknown as NextApiResponse);
  return res;
};

beforeEach(() => {
  Object.assign(env, { DISABLE_EMAIL_SIGNUP: false, INVITE_ONLY: false });
  jest.mocked(readEmailForm).mockResolvedValue(form);
  jest.mocked(normalizeEmail).mockReturnValue(email);
  jest
    .mocked(consumeEmailVerification)
    .mockResolvedValue({ result: 'ok', userId: 7, accountEmail: email });
});

describe('email sign-in routes', () => {
  it.each([false, true])(
    'rejects GET before processing any data (verification %s)',
    async (verify) => {
      const res = await invoke(verify, 'GET');
      expect(res.status).toHaveBeenCalledWith(405);
      expect(res.setHeader).toHaveBeenCalledWith('Allow', 'POST');
      expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
      expect(res.setHeader).toHaveBeenCalledWith('Referrer-Policy', 'no-referrer');
      expect(readEmailForm).not.toHaveBeenCalled();
      expect(nextAuth).not.toHaveBeenCalled();
    },
  );

  it('fails closed when the provider is unavailable', async () => {
    const host = jest.replaceProperty(env, 'EMAIL_SERVER_HOST', '');
    try {
      expect((await invoke(false)).status).toHaveBeenCalledWith(503);
      expect((await invoke(true)).status).toHaveBeenCalledWith(503);
      expect(readEmailForm).not.toHaveBeenCalled();
      expect(nextAuth).not.toHaveBeenCalled();
    } finally {
      host.restore();
    }
  });

  it('stops invalid forms and addresses before any database operation', async () => {
    jest.mocked(readEmailForm).mockResolvedValueOnce(null);
    expect((await invoke(true)).status).toHaveBeenCalledWith(400);
    jest.mocked(normalizeEmail).mockReturnValueOnce(null);
    expect((await invoke(false)).status).toHaveBeenCalledWith(400);
    expect(requestEmailVerification).not.toHaveBeenCalled();
    expect(consumeEmailVerification).not.toHaveBeenCalled();
    expect(nextAuth).not.toHaveBeenCalled();
  });

  it('requests a challenge without invoking the NextAuth callback', async () => {
    jest.mocked(requestEmailVerification).mockResolvedValueOnce('ok');
    const res = await invoke(false);
    expect(requestEmailVerification).toHaveBeenCalledWith(email, form.callbackUrl, 'it');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({});
    expect(nextAuth).not.toHaveBeenCalled();
  });

  it.each([
    { result: 'invalid' as const, status: 400 },
    { result: 'limited' as const, status: 429 },
    { result: 'unavailable' as const, status: 503 },
  ])('returns $status without credentials for $result', async ({ result, status }) => {
    const limit = { result: 'limited' as const, retryAfter: 70 };
    jest
      .mocked(requestEmailVerification)
      .mockResolvedValueOnce('limited' === result ? limit : result);
    jest
      .mocked(consumeEmailVerification)
      .mockResolvedValueOnce('limited' === result ? limit : { result });
    const send = await invoke(false);
    const verify = await invoke(true);
    expect(send.status).toHaveBeenCalledWith(status);
    expect(verify.status).toHaveBeenCalledWith(status);
    if ('limited' === result) {
      expect(send.setHeader).toHaveBeenCalledWith('Retry-After', 70);
      expect(verify.setHeader).toHaveBeenCalledWith('Retry-After', 70);
    }
    expect(send.json).toHaveBeenCalledWith({});
    expect(verify.json).toHaveBeenCalledWith({});
    expect(nextAuth).not.toHaveBeenCalled();
  });

  it('does not disclose internal errors', async () => {
    jest.mocked(consumeEmailVerification).mockRejectedValueOnce(new Error('database unavailable'));
    const res = await invoke(true);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({});
    expect(nextAuth).not.toHaveBeenCalled();
  });
});

describe('single-request NextAuth callback', () => {
  it('replaces user input and permits just one NextAuth redemption for the verified address', async () => {
    await invoke(true);
    expect(consumeEmailVerification).toHaveBeenCalledWith(email, form.token);
    expect(nextAuth).toHaveBeenCalledTimes(1);
    const [req, , options] = nextAuth.mock.calls[0]!;
    expect(req.method).toBe('GET');
    expect(req.query).toEqual({
      nextauth: ['callback', 'email'],
      email,
      token: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(req.body).toEqual({ json: 'true', callbackUrl: form.callbackUrl });
    const token = String(req.query.token);
    const proof = { identifier: email, token };
    expect(
      await options.adapter!.useVerificationToken!({ identifier: 'other@example.test', token }),
    ).toBeNull();
    expect(await options.adapter!.useVerificationToken!(proof)).toMatchObject(proof);
    expect(await options.adapter!.useVerificationToken!(proof)).toBeNull();
  });

  it('requires the same account throughout verification and session creation', async () => {
    await invoke(true);
    const scoped = nextAuth.mock.calls[0]![2].adapter!;
    adapter.getUserByEmail.mockResolvedValueOnce({ id: 7 }).mockResolvedValueOnce({ id: 8 });
    expect(await scoped.getUserByEmail!(email)).toEqual({ id: 7 });
    await expect(scoped.getUserByEmail!(email)).rejects.toThrow();
    adapter.getUserByEmail.mockResolvedValueOnce(null);
    await expect(scoped.getUserByEmail!(email)).rejects.toThrow();
    expect(() => scoped.createUser!({ email })).toThrow();
    expect(adapter.createUser).not.toHaveBeenCalled();
  });

  it('allows registration only for the verified new address and rechecks signup policy', async () => {
    jest
      .mocked(consumeEmailVerification)
      .mockResolvedValueOnce({ result: 'ok', userId: null, accountEmail: email });
    await invoke(true);
    const scoped = nextAuth.mock.calls[0]![2].adapter!;
    adapter.getUserByEmail.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 7 });
    expect(await scoped.getUserByEmail!(email)).toBeNull();
    await expect(scoped.getUserByEmail!(email)).rejects.toThrow();
    expect(() => scoped.createUser!({ email: 'other@example.test' })).toThrow();
    const user = { email };
    Object.assign(env, { DISABLE_EMAIL_SIGNUP: true });
    expect(() => scoped.createUser!(user)).toThrow();
    Object.assign(env, { DISABLE_EMAIL_SIGNUP: false, INVITE_ONLY: true });
    expect(() => scoped.createUser!(user)).toThrow();
    expect(adapter.createUser).not.toHaveBeenCalled();
    Object.assign(env, { INVITE_ONLY: false });
    await scoped.createUser!(user);
    expect(adapter.createUser).toHaveBeenCalledWith(user);
  });
});
