import { getCsrfToken } from 'next-auth/react';

export interface EmailChallenge {
  email: string;
  callbackUrl: string;
  linkToken?: string;
  mailLimited?: boolean;
  retryMinutes?: number;
}

export type EmailResult =
  | { status: 200; url?: string }
  | { status: 400 | 503 }
  | { status: 429; minutes?: number };

// Return an app-relative path even when NextAuth supplies an absolute callback.
export const localCallback = (value: string | undefined, origin: string) => {
  const fallback = '/balances';
  if (!value || (!value.startsWith('/') && !/^https?:\/\//i.test(value))) {
    return fallback;
  }

  try {
    const url = new URL(value, origin);
    if (
      url.origin !== new URL(origin).origin ||
      url.username ||
      url.password ||
      url.pathname.startsWith('//') ||
      /^\/(?:api\/)?auth(?:\/|$)/i.test(url.pathname)
    ) {
      return fallback;
    }
    return url.pathname + url.search;
  } catch {
    return fallback;
  }
};

// Mail readers may preload a link. Reading it never makes a verification request.
export const takeEmailLink = (): EmailChallenge | null => {
  const { hash, pathname, origin } = window.location;
  if (!hash) {
    return null;
  }

  // Next also keeps the previous URL in history.state.as.
  window.history.replaceState(
    { ...window.history.state, as: pathname, url: pathname },
    '',
    pathname,
  );
  const fields = new URLSearchParams(hash.slice(1));
  const email = fields.get('email');
  const linkToken = fields.get('token');
  if (
    !email ||
    !/^[^\s@]+@[^\s@]+$/.test(email) ||
    !linkToken ||
    !/^[A-Za-z0-9_-]{43}$/.test(linkToken) ||
    1 !== fields.getAll('email').length ||
    1 !== fields.getAll('token').length ||
    fields.getAll('callbackUrl').length > 1
  ) {
    return null;
  }

  return { email, linkToken, callbackUrl: localCallback(fields.get('callbackUrl') ?? '', origin) };
};

export const postEmail = async (
  email: string,
  callbackUrl: string,
  token?: string,
): Promise<EmailResult> => {
  try {
    const csrfToken = await getCsrfToken();
    if (!csrfToken) {
      return { status: 503 };
    }
    const body = new URLSearchParams({ email, callbackUrl, csrfToken, json: 'true' });
    if (undefined !== token) {
      body.set('token', token);
    }
    const path = undefined === token ? '/api/auth/signin/email' : '/api/auth/callback/email';
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      mode: 'same-origin',
      credentials: 'same-origin',
      referrerPolicy: 'origin',
      cache: 'no-store',
      redirect: 'error',
      body,
    });
    if (429 === response.status) {
      const seconds = Number(response.headers.get('Retry-After'));
      const minutes = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds / 60) : undefined;
      return { status: 429, minutes };
    }
    if (200 !== response.status) {
      return { status: 400 === response.status ? 400 : 503 };
    }
    const result: unknown = await response.json();
    if (!result || 'object' !== typeof result) {
      return { status: 503 };
    }

    if (undefined === token) {
      return { status: 200 };
    }
    // NextAuth also returns 200 with a redirect to an error page for some failures.
    const { origin } = window.location;
    if (
      !('url' in result) ||
      callbackUrl !== localCallback(callbackUrl, origin) ||
      (result.url !== callbackUrl && result.url !== origin + callbackUrl)
    ) {
      return { status: 400 };
    }
    return { status: 200, url: callbackUrl };
  } catch {
    return { status: 503 };
  }
};
