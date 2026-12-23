import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { NextApiRequest } from 'next';

import { parseEmailForm, readEmailForm, validCsrf } from '~/server/emailForm';

const origin = 'https://split.example.test';
const secret = 'test-only-secret';
const csrfToken = 'a'.repeat(64);
const signature = createHash('sha256').update(csrfToken).update(secret).digest('hex');
const cookie = `${csrfToken}|${signature}`;
const email = 'owner+one@example.test';
const callbackUrl = '/balances?group=5';
const form = new URLSearchParams({ email, callbackUrl, csrfToken, json: 'true' }).toString();
const request = (chunks = [form]) =>
  Object.assign(Readable.from(chunks.map((value) => Buffer.from(value))), {
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    cookies: { '__Host-next-auth.csrf-token': cookie },
    query: {},
  }) as unknown as NextApiRequest;

describe('NextAuth CSRF validation', () => {
  it('requires matching tokens, a valid signature and a non-empty signing key', () => {
    expect(validCsrf(csrfToken, cookie, secret)).toBe(true);
    expect(validCsrf(csrfToken, undefined, secret)).toBe(false);
    expect(validCsrf(csrfToken, csrfToken, secret)).toBe(false);
    expect(validCsrf('b'.repeat(64), cookie, secret)).toBe(false);
    expect(validCsrf(csrfToken, cookie, 'other-secret')).toBe(false);
    expect(validCsrf(csrfToken, cookie, '')).toBe(false);
  });

  it('accepts a complete signed form delivered in multiple chunks', async () => {
    const req = request([form.slice(0, 10), form.slice(10), '&token=00001234']);
    expect(await readEmailForm(req, origin, secret, true)).toEqual({
      email,
      csrfToken,
      callbackUrl: origin + callbackUrl,
      token: '00001234',
    });
  });

  it('uses the unprefixed cookie only for local HTTP development', async () => {
    const req = request();
    req.cookies = { 'next-auth.csrf-token': cookie };
    expect(await readEmailForm(req, origin, secret, false)).toBeNull();
    const local = request();
    local.cookies = req.cookies;
    local.headers.origin = 'http://localhost:3000';
    expect(await readEmailForm(local, local.headers.origin, secret, false)).toMatchObject({
      email,
    });
  });
});

describe('email sign-in request boundaries', () => {
  it.each([
    { origin: undefined },
    { origin: 'null' },
    { origin: 'https://other.example.test' },
    { 'content-type': 'application/json' },
    { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-16' },
    { 'content-encoding': 'gzip' },
    { 'if-modified-since': 'Fri, 01 Jan 2021 00:00:00 GMT' },
    { 'if-none-match': '*' },
  ])('rejects inappropriate origin, encoding or conditional headers %#', async (headers) => {
    const req = request();
    Object.assign(req.headers, headers);
    expect(await readEmailForm(req, origin, secret, false)).toBeNull();
  });

  it('rejects query parameters and oversized streams', async () => {
    const req = request();
    req.query = { email };
    expect(await readEmailForm(req, origin, secret, false)).toBeNull();
    const large = request([form, 'x'.repeat(8192)]);
    expect(await readEmailForm(large, origin, secret, false)).toBeNull();
  });

  it.each([
    '',
    `${form}&email=owner`,
    `${form}&csrfToken=${csrfToken}`,
    `${form}&token=00001234`,
    `${form}&unknown=1`,
    form.replace('email=', '%65mail='),
    form.replace('owner', '%xx'),
    form.replace('owner', '%0A'),
    form.replace('owner', '%FF'),
    form.replace('true', 'false'),
  ])('rejects ambiguous or malformed sends %#', (raw) => {
    expect(parseEmailForm(raw, origin, false)).toBeNull();
  });

  it('requires exactly one non-empty token for verification', () => {
    expect(parseEmailForm(form, origin, true)).toBeNull();
    expect(parseEmailForm(`${form}&token=`, origin, true)).toBeNull();
    expect(parseEmailForm(`${form}&token=1&token=2`, origin, true)).toBeNull();
  });

  it.each([
    '',
    'balances',
    '//outside.example.test',
    '/\\outside.example.test',
    'https://outside.example.test',
    'https://user@split.example.test',
    'https://split.example.test//outside.example.test',
    '/auth/signin',
    '/api/auth/callback/email',
    '/app/../API/AUTH/signin',
  ])('rejects non-local or authentication redirects %#', (destination) => {
    const fields = new URLSearchParams(form);
    fields.set('callbackUrl', destination);
    expect(parseEmailForm(fields.toString(), origin, false)).toBeNull();
  });
});
