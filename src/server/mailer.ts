import { type Transporter, createTransport } from 'nodemailer';

import { env } from '~/env';
import { escapeHtml } from '~/lib/utils';

// oxlint-disable-next-line init-declarations
let transporter: Transporter;

const port = Number(env.EMAIL_SERVER_PORT || 587);
const implicitTLS = 465 === port;
// A local test sink may use plain SMTP only when explicitly selected outside production.
const localSink =
  'production' !== env.NODE_ENV &&
  !env.EMAIL_TLS_REJECT_UNAUTHORIZED &&
  ['127.0.0.1', '::1', 'localhost'].includes(env.EMAIL_SERVER_HOST ?? '');

export const mailServerConfig = {
  host: env.EMAIL_SERVER_HOST,
  port,
  secure: implicitTLS,
  requireTLS: !implicitTLS && !localSink,
  auth: env.EMAIL_SERVER_USER
    ? { user: env.EMAIL_SERVER_USER, pass: env.EMAIL_SERVER_PASSWORD }
    : undefined,
  tls: { rejectUnauthorized: !localSink },
};

const getTransporter = () => {
  if (transporter) {
    return transporter;
  }

  if (!mailServerConfig.host) {
    return undefined;
  }

  const transport = {
    ...mailServerConfig,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  };

  transporter = createTransport(transport);
  return transporter;
};

export async function sendSignUpEmail(
  email: string,
  url: string,
  token: string,
  language = 'en',
): Promise<boolean> {
  const { host } = new URL(url);
  const italian = 'it' === language;
  const subject = italian ? 'Accedi a split-pro-sec' : 'Sign in to split-pro-sec';
  const action = italian ? `Accedi a ${host}` : `Sign in to ${host}`;
  const intro = italian
    ? 'Apri il link e conferma l’accesso oppure inserisci questo codice.'
    : 'Open the link and confirm your sign-in, or enter this code.';
  const expiry = italian
    ? 'Il link e il codice scadono dopo 10 minuti. Puoi usarne uno solo, una volta.'
    : 'The link and code expire in 10 minutes. You can use either one, once.';
  const warning = italian
    ? 'Se non hai richiesto l’accesso, ignora questa email. Non condividere il codice o il link.'
    : 'If you did not request this email, ignore it. Keep the link and code private.';
  const text = `${intro}\n\n${token}\n\n${action}\n${url}\n\n${expiry}\n\n${warning}`;
  const html = `<p>${intro}</p>
<p style="font-size:24px;letter-spacing:0.14em"><strong>${escapeHtml(token)}</strong></p>
<p><a href="${escapeHtml(url)}" rel="noreferrer">${escapeHtml(action)}</a></p>
<p>${expiry}</p><p>${warning}</p>`;

  return await sendMail(email, subject, text, html);
}

export async function sendInviteEmail(email: string, name: string) {
  if (!env.ENABLE_SENDING_INVITES) {
    throw new Error('Sending invites is not enabled');
  }

  const { host } = new URL(env.NEXTAUTH_URL);

  if ('development' === env.NODE_ENV) {
    return true;
  }

  const subject = 'Invitation to split-pro-sec';
  const text = `Hey,\n\nYou have been invited to split-pro-sec by ${name}. It's a completely open source free alternative to splitwise. You can sign in to split-pro-sec by clicking the below URL:\n${env.NEXTAUTH_URL}\n\nThanks,\nsplit-pro-sec Team`;
  const html = `<p>Hey,</p> <p>You have been invited to split-pro-sec by ${escapeHtml(name)}. It's a completely open source free alternative to splitwise. You can sign in to split-pro-sec by clicking the below URL:</p><p><a href="${env.NEXTAUTH_URL}">Sign in to ${host}</a></p><br><p>Thanks,<br/>split-pro-sec Team</p>`;

  return await sendMail(email, subject, text, html);
}

export async function sendFeedbackEmail(
  feedback: string,
  user: { name?: string | null; email?: string | null },
) {
  if (!env.FEEDBACK_EMAIL) {
    return;
  }

  const subject = `Feedback received on split-pro-sec from ${user.name}`;
  const text = [user.name, feedback, user.email].join('\n\n');

  await sendMail(env.FEEDBACK_EMAIL, subject, text, escapeHtml(text), user.email ?? undefined);
}

async function sendMail(
  email: string,
  subject: string,
  text: string,
  html: string,
  replyTo?: string,
) {
  try {
    const mailTransporter = getTransporter();
    if (!mailTransporter) {
      return false;
    }

    await mailTransporter.sendMail({
      to: email,
      from: env.FROM_EMAIL,
      subject,
      text,
      html,
      replyTo,
    });
    return true;
  } catch {
    // SMTP errors may quote addresses, credentials or message contents.
    return false;
  }
}
