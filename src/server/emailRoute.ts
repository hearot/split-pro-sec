import { randomBytes } from 'node:crypto';
import type { NextApiHandler } from 'next';
import NextAuth, { type NextAuthOptions } from 'next-auth';
import type { AdapterUser } from 'next-auth/adapters';

import { env } from '~/env';
import { authOptions } from './auth';
import { readEmailForm } from './emailForm';
import {
  consumeEmailVerification,
  normalizeEmail,
  requestEmailVerification,
} from './emailVerification';

// Only this invocation of NextAuth may establish a session after a committed redemption.
// Never put the submitted code or link in a query, a cookie, or the legacy token table.
function verifiedOptions(email: string, userId: number | null): NextAuthOptions {
  const adapter = authOptions.adapter;
  if (!adapter?.getUserByEmail || !adapter.createUser) {
    throw new Error('Missing authentication adapter');
  }
  const { getUserByEmail, createUser } = adapter;
  let consumed = false;
  return {
    ...authOptions,
    adapter: {
      ...adapter,
      useVerificationToken({ identifier, token }) {
        if (consumed || identifier !== email) {
          return null;
        }
        consumed = true;
        return { identifier, token, expires: new Date(Date.now() + 60_000) };
      },
      async getUserByEmail(address) {
        const user = await getUserByEmail(address);
        if (address !== email || (user?.id ?? null) !== userId) {
          throw new Error('Account changed during verification');
        }
        return user;
      },
      createUser(user: Omit<AdapterUser, 'id'>) {
        if (
          null !== userId ||
          user.email !== email ||
          env.DISABLE_EMAIL_SIGNUP ||
          env.INVITE_ONLY
        ) {
          throw new Error('Email registration disabled');
        }
        return createUser(user);
      },
    },
  };
}

const status = { ok: 200, limited: 429, invalid: 400, unavailable: 503 };

export const emailRoute =
  (verify: boolean): NextApiHandler =>
  async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if ('POST' !== req.method) {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({});
    }
    if (!env.EMAIL_SERVER_HOST || !env.NEXTAUTH_SECRET || !env.VERIFICATION_KEY) {
      return res.status(503).json({});
    }
    try {
      const origin = new URL(env.NEXTAUTH_URL).origin;
      const form = await readEmailForm(req, origin, env.NEXTAUTH_SECRET, verify);
      const email = form && normalizeEmail(form.email);
      if (!form || !email) {
        return res.status(400).json({});
      }
      if (!verify) {
        const language = 'it' === req.cookies.NEXT_LOCALE ? 'it' : 'en';
        const result = await requestEmailVerification(email, form.callbackUrl, language);
        if ('object' === typeof result) {
          res.setHeader('Retry-After', result.retryAfter);
          return res.status(status.limited).json({});
        }
        return res.status(status[result]).json({});
      }
      const proof = await consumeEmailVerification(email, form.token);
      if ('ok' !== proof.result) {
        if ('limited' === proof.result) {
          res.setHeader('Retry-After', proof.retryAfter);
        }
        return res.status(status[proof.result]).json({});
      }

      // NextAuth v4 expects an internal GET for email callbacks.
      // Replace every input, including the callback URL cookie's default.
      req.method = 'GET';
      req.query = {
        nextauth: ['callback', 'email'],
        email: proof.accountEmail,
        token: randomBytes(32).toString('hex'),
      };
      req.body = { json: 'true', callbackUrl: form.callbackUrl };
      await NextAuth(req, res, verifiedOptions(proof.accountEmail, proof.userId));
    } catch {
      if (!res.headersSent) {
        res.status(503).json({});
      }
    }
  };
