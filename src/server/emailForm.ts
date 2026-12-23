import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextApiRequest } from 'next';

const MAX_BYTES = 8192;
const formType = /^application\/x-www-form-urlencoded(?:\s*;\s*charset=(?:"utf-8"|utf-8))?$/i;

// Match NextAuth v4's signed double-submit cookie. Never trust a token from the body alone.
export function validCsrf(token: string, cookie: string | undefined, secret: string): boolean {
  if (
    !secret ||
    !/^[a-f0-9]{64}$/.test(token) ||
    !cookie ||
    !/^[a-f0-9]{64}\|[a-f0-9]{64}$/.test(cookie)
  ) {
    return false;
  }
  const signature = createHash('sha256')
    .update(token + secret)
    .digest('hex');
  return timingSafeEqual(Buffer.from(cookie), Buffer.from(`${token}|${signature}`));
}

export function parseEmailForm(raw: string, origin: string, verify: boolean) {
  if (!raw || raw.length > MAX_BYTES || !/^[ -~]+$/.test(raw) || /%(?![\da-f]{2})/i.test(raw)) {
    return null;
  }
  const fields = raw.split('&');
  if (fields.length > 20 || fields.some((field) => !/^[A-Za-z]+=/.test(field))) {
    return null;
  }
  const form = new URLSearchParams(raw);
  const allowed = ['email', 'csrfToken', 'callbackUrl', 'json'];
  if (verify) {
    allowed.push('token');
  }
  for (const [name, value] of form) {
    if (!allowed.includes(name) || 1 !== form.getAll(name).length || !/^[ -~]*$/.test(value)) {
      return null;
    }
  }
  if ('true' !== form.get('json') || (verify && !form.get('token'))) {
    return null;
  }
  const value = form.get('callbackUrl');
  if (
    !value ||
    value.includes('\\') ||
    value.startsWith('//') ||
    (!value.startsWith('/') && !/^https?:\/\//i.test(value))
  ) {
    return null;
  }
  const destination = URL.parse(value, origin);
  if (
    !destination ||
    destination.origin !== origin ||
    destination.username ||
    destination.password ||
    destination.pathname.startsWith('//') ||
    /^\/(?:api\/)?auth(?:\/|$)/i.test(destination.pathname) ||
    !['https:', 'http:'].includes(destination.protocol)
  ) {
    return null;
  }
  return {
    email: form.get('email') ?? '',
    csrfToken: form.get('csrfToken') ?? '',
    callbackUrl: destination.href,
    token: form.get('token') ?? '',
  };
}

export async function readEmailForm(
  req: NextApiRequest,
  origin: string,
  secret: string,
  verify: boolean,
) {
  if (
    req.headers.origin !== origin ||
    Object.keys(req.query).length ||
    'if-none-match' in req.headers ||
    'if-modified-since' in req.headers ||
    !formType.test(req.headers['content-type'] ?? '') ||
    req.headers['content-encoding']
  ) {
    return null;
  }
  let body = '';
  for await (const chunk of req) {
    if (!Buffer.isBuffer(chunk) || body.length + chunk.length > MAX_BYTES) {
      return null;
    }
    body += chunk.toString('latin1');
  }
  const form = parseEmailForm(body, origin, verify);
  const name = origin.startsWith('https:') ? '__Host-next-auth.csrf-token' : 'next-auth.csrf-token';
  return form && validCsrf(form.csrfToken, req.cookies[name], secret) ? form : null;
}
