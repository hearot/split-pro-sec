import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { type Socket, createServer } from 'node:net';
import { TLSSocket, createSecureContext } from 'node:tls';

import { expect, test } from './fixtures';

// The regular fixture installs a session. This test must acquire its own through NextAuth.
test.use({
  storageState: { cookies: [], origins: [] },
  trace: 'off',
  video: 'off',
  screenshot: 'off',
  serviceWorkers: 'allow',
});
test.skip('1' !== process.env.E2E_SMTP_TEST, 'Requires the isolated loopback SMTP test server');

// Only accept synthetic recipients over STARTTLS. No forwarding or filesystem spool.
const startMailbox = async () => {
  const { E2E_EXTERNAL_SERVER, E2E_SMTP_CERT, E2E_SMTP_KEY, EMAIL_SERVER_HOST, EMAIL_SERVER_PORT } =
    process.env;
  if (
    '1' !== E2E_EXTERNAL_SERVER ||
    '127.0.0.1' !== EMAIL_SERVER_HOST ||
    '2465' !== EMAIL_SERVER_PORT ||
    !E2E_SMTP_CERT ||
    !E2E_SMTP_KEY
  ) {
    throw new Error(
      'Use an isolated test instance and supply the temporary SMTP certificate and key',
    );
  }
  const secureContext = createSecureContext({
    cert: readFileSync(E2E_SMTP_CERT),
    key: readFileSync(E2E_SMTP_KEY),
  });
  const messages: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    let stream: Socket = socket;
    let input = '';
    let message: string[] | null = null;
    let recipient = false;

    const read = (bytes: Buffer) => {
      input += bytes.toString('utf8');
      while (input.includes('\r\n')) {
        const end = input.indexOf('\r\n');
        const line = input.slice(0, end);
        input = input.slice(end + 2);
        if (message) {
          if ('.' === line) {
            messages.push(message.join('\r\n'));
            message = null;
            recipient = false;
            stream.write('250 queued\r\n');
          } else {
            message.push(line);
          }
        } else if (line.startsWith('EHLO ')) {
          stream.write(
            stream === socket ? '250-localhost\r\n250 STARTTLS\r\n' : '250 localhost\r\n',
          );
        } else if ('STARTTLS' === line && stream === socket) {
          socket.off('data', read);
          socket.write('220 Ready to start TLS\r\n');
          stream = new TLSSocket(socket, { isServer: true, secureContext });
          stream.on('error', () => socket.destroy());
          stream.on('data', read);
          input = '';
          return;
        } else if ('QUIT' === line) {
          stream.end('221 bye\r\n');
        } else if (stream === socket) {
          stream.end('530 TLS required\r\n');
        } else if (line.startsWith('MAIL FROM:')) {
          stream.write('250 OK\r\n');
        } else if (/^RCPT TO:<test-[a-f0-9-]+@example\.test>$/i.test(line)) {
          recipient = true;
          stream.write('250 OK\r\n');
        } else if ('DATA' === line && recipient) {
          message = [];
          stream.write('354 send message\r\n');
        } else {
          stream.end('550 refused\r\n');
        }
      }
    };
    socket.on('data', read);
    socket.write('220 localhost ESMTP\r\n');
  });
  server.listen(2465, '127.0.0.1');
  await once(server, 'listening');
  return {
    messages,
    close() {
      server.close();
      for (const socket of sockets) {
        socket.destroy();
      }
      messages.length = 0;
    },
  };
};

const readMessage = (raw: string, origin: string) => {
  const part = raw
    .split(/\r\n--[^\r\n]+\r\n/)
    .find((value) => /^Content-Type: text\/plain/im.test(value));
  if (!part) {
    throw new Error('Missing plain text email');
  }
  const body = part.slice(part.indexOf('\r\n\r\n') + 4);
  const text = /Content-Transfer-Encoding: base64/i.test(part)
    ? Buffer.from(body, 'base64').toString('utf8')
    : body
        .replace(/=\r\n/g, '')
        .replace(/=([0-9a-f]{2})/gi, (_, value: string) =>
          String.fromCharCode(Number.parseInt(value, 16)),
        );
  const lines = text.split(/\r?\n/);
  const code = lines.find((line) => /^[0-9]{8}$/.test(line));
  const link = lines.find((line) => line.startsWith(`${origin}/auth/signin#`));
  if (!code || !link) {
    throw new Error('Expected an eight-digit code and a local sign-in link');
  }
  return { code, link };
};

test('anonymous sessions sign in by code or by explicit link confirmation', async ({
  page,
  db,
  scenario,
  baseURL,
}) => {
  if (!baseURL) {
    throw new Error('Missing local base URL');
  }
  const mailbox = await startMailbox();
  const origin = new URL(baseURL).origin;
  let callbacks = 0;
  let exposed = false;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if ('/api/auth/callback/email' === url.pathname) {
      callbacks += 1;
      exposed ||= 'POST' !== request.method() || Boolean(url.search);
    }
    exposed ||= url.searchParams.has('token') || url.searchParams.has('email');
  });

  const sessionUser = async () => {
    const response = await page.request.get('/api/auth/session');
    const session = (await response.json()) as { user?: { id: number } };
    return session.user?.id;
  };
  const submit = async (id: number) => {
    const [verified] = await Promise.all([
      page.waitForResponse((res) => '/api/auth/callback/email' === new URL(res.url()).pathname),
      page.getByRole('button', { name: 'Confirm sign-in' }).click(),
    ]);
    expect(verified.status()).toBe(200);
    await expect.poll(() => new URL(page.url()).pathname === '/en/balances').toBe(true);
    expect(await sessionUser()).toBe(id);
  };
  const requestEmail = async (email: string | null) => {
    if (!email?.endsWith('@example.test')) {
      throw new Error('Synthetic test account required');
    }
    const response = await page.goto('/en/auth/signin?callbackUrl=%2Fen%2Fbalances');
    expect(response?.headers()['cache-control']).toContain('no-store');
    expect(response?.headers()['referrer-policy']).toBe('no-referrer');
    expect(await sessionUser()).toBeUndefined();
    await page.getByLabel('Enter your email').fill(email);
    const [delivery] = await Promise.all([
      page.waitForResponse((res) => '/api/auth/signin/email' === new URL(res.url()).pathname),
      page.getByRole('button', { name: 'Email me a code and link' }).click(),
    ]);
    expect(delivery.status()).toBe(200);
    expect(mailbox.messages.length).toBe(1);
    return readMessage(mailbox.messages.shift() ?? '', origin);
  };
  try {
    const { code } = await requestEmail(scenario.owner.email);
    await page.getByLabel('Eight-digit sign-in code').focus();
    await page.keyboard.insertText(code);
    await submit(scenario.owner.id);

    await page.goto('about:blank');
    await page.context().clearCookies();
    const { link } = await requestEmail(scenario.member.email);
    await page.evaluate((href) => window.location.assign(href), link);
    await expect(page.getByRole('heading', { name: 'Confirm sign-in' })).toBeVisible();
    expect(Boolean(new URL(page.url()).hash)).toBe(false);
    expect(callbacks).toBe(1);
    expect(await sessionUser()).toBeUndefined();
    await submit(scenario.member.id);
    expect(callbacks).toBe(2);
    expect(exposed).toBe(false);
    const cachedAuth = await page.evaluate(async () => {
      const entries = await Promise.all(
        (await caches.keys()).map(async (key) => (await caches.open(key)).keys()),
      );
      return entries.flat().some((request) => /\/auth(?:\/|$)/.test(new URL(request.url).pathname));
    });
    expect(cachedAuth).toBe(false);

    // The first successful login already used one send and one check for the owner.
    await page.goto('about:blank');
    await page.context().clearCookies();
    await requestEmail(scenario.owner.email);
    const latest = await requestEmail(scenario.owner.email);
    const limited = await page.evaluate(
      async ({ email, wrong }) => {
        const { csrfToken } = (await (await fetch('/api/auth/csrf')).json()) as {
          csrfToken: string;
        };
        const post = async (verify: boolean) => {
          const body = new URLSearchParams({
            email,
            callbackUrl: '/en/balances',
            csrfToken,
            json: 'true',
          });
          if (verify) {
            body.set('token', wrong);
          }
          const response = await fetch(
            verify ? '/api/auth/callback/email' : '/api/auth/signin/email',
            { method: 'POST', referrerPolicy: 'origin', body },
          );
          return { status: response.status, retry: Number(response.headers.get('Retry-After')) };
        };
        const send = await post(false);
        const checks = await Promise.all(Array.from({ length: 10 }, () => post(true)));
        return { send, checks };
      },
      { email: scenario.owner.email!, wrong: '00000000' === latest.code ? '00000001' : '00000000' },
    );
    expect(limited.send.status).toBe(429);
    expect(limited.send.retry).toBeGreaterThan(0);
    expect(limited.checks.filter(({ status }) => 400 === status)).toHaveLength(9);
    expect(limited.checks.filter(({ status, retry }) => 429 === status && retry > 0)).toHaveLength(
      1,
    );
    expect(mailbox.messages).toHaveLength(0);
    expect(await sessionUser()).toBeUndefined();
  } finally {
    mailbox.close();
    // Quotas have no foreign key and survive ordinary user cleanup.
    const keys = [scenario.owner, scenario.member]
      .flatMap(({ email }) => (email?.endsWith('@example.test') ? [email] : []))
      .map((email) => createHash('sha256').update(email).digest('hex'));
    const where = { addressKey: { in: keys } };
    await db.$transaction([
      db.emailVerification.deleteMany({ where }),
      db.emailVerificationEvent.deleteMany({ where }),
    ]);
  }
});
