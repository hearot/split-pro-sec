/** @jest-environment jsdom */

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { getCsrfToken } from 'next-auth/react';

import SignIn from '~/pages/auth/signin';
import { renderWithProviders } from '~/tests/helpers/render';
import { localCallback, postEmail, takeEmailLink } from '~/utils/emailSignIn';

jest.mock('next-auth/react', () => ({
  ...jest.requireActual('next-auth/react'),
  getCsrfToken: jest.fn(),
}));

jest.mock('~/server/auth', () => ({ getServerAuthSession: jest.fn() }));
jest.mock('~/utils/i18n/server', () => ({ customServerSideTranslations: jest.fn() }));
jest.mock('~/env', () => ({ env: {} }));

const request = jest.fn();
const oldFetch = global.fetch;
const oldObserver = global.ResizeObserver;
const oldElementFromPoint = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
const address = 'alice@example.org';
const link = 'r'.repeat(43);
const target = '/join-group?code=team';

const openSignIn = () =>
  renderWithProviders(
    <SignIn
      feedbackEmail=""
      signedIn={false}
      oauthAutoRedirect={false}
      callbackUrl={target}
      error=""
      providers={[
        {
          id: 'email',
          type: 'email',
          name: 'Email',
          signinUrl: '/api/auth/signin/email',
          callbackUrl: '/api/auth/callback/email',
        },
      ]}
    />,
    { session: null },
  );

const askForEmail = () => {
  openSignIn();
  fireEvent.change(screen.getByLabelText('Enter your email'), {
    target: { value: 'Alice@example.org' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Email me a code and link' }));
};

beforeEach(() => {
  document.elementFromPoint = () => null;
  global.fetch = request;
  global.ResizeObserver = jest.fn().mockImplementation(() => ({
    observe: jest.fn(),
    unobserve: jest.fn(),
    disconnect: jest.fn(),
  }));
  request.mockReset();
  jest.mocked(getCsrfToken).mockResolvedValue('test-csrf');
  window.history.replaceState({}, '', '/auth/signin');
});

afterEach(() => {
  if (oldElementFromPoint) {
    Object.defineProperty(document, 'elementFromPoint', oldElementFromPoint);
  } else {
    Reflect.deleteProperty(document, 'elementFromPoint');
  }
  global.fetch = oldFetch;
  global.ResizeObserver = oldObserver;
  window.history.replaceState({}, '', '/');
});

describe('email sign-in', () => {
  it('only confirms a link on demand, after removing credentials from history', async () => {
    const params = new URLSearchParams({ email: address, token: link, callbackUrl: target });
    const path = `/auth/signin#${params}`;
    window.history.replaceState({ as: path, url: path }, '', path);
    request.mockResolvedValue({ status: 400 });
    openSignIn();

    expect(window.location.hash).toBe('');
    expect(window.history.state).toMatchObject({ as: '/auth/signin', url: '/auth/signin' });
    expect(screen.getByText(/Continue as alice@example.org/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(link);
    expect(request).not.toHaveBeenCalled();
    expect(getCsrfToken).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm sign-in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid or has expired');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      '/api/auth/callback/email',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        credentials: 'same-origin',
        referrerPolicy: 'origin',
        cache: 'no-store',
      }),
    );
    expect(Object.fromEntries(request.mock.calls[0][1].body)).toEqual({
      email: address,
      callbackUrl: target,
      token: link,
      csrfToken: 'test-csrf',
      json: 'true',
    });
  });

  it('preserves leading zeroes, sends the code by POST and respects the retry time', async () => {
    request
      .mockResolvedValueOnce({ status: 200, json: async () => ({}) })
      .mockResolvedValueOnce({ status: 429, headers: { get: () => '61' } });
    askForEmail();
    const input = await screen.findByLabelText('Eight-digit sign-in code');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(input).toHaveAttribute('autocomplete', 'one-time-code');
    expect(input).toHaveAttribute('maxlength', '8');
    expect(request.mock.calls[0][0]).toBe('/api/auth/signin/email');
    expect(Object.fromEntries(request.mock.calls[0][1].body)).toEqual({
      email: address,
      callbackUrl: target,
      csrfToken: 'test-csrf',
      json: 'true',
    });

    fireEvent.change(input, { target: { value: '12345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm sign-in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter all eight digits');
    expect(request).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: '00003456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm sign-in' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('2 minutes'));
    expect(request.mock.calls[1][0]).toBe('/api/auth/callback/email');
    expect(request.mock.calls[1][1].body.get('token')).toBe('00003456');
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('');
  });

  it('allows an existing code after a refused resend', async () => {
    request.mockResolvedValueOnce({ status: 429, headers: { get: () => null } });
    askForEmail();
    expect(await screen.findByRole('alert')).toHaveTextContent('No new email was sent');
    expect(screen.getByLabelText('Eight-digit sign-in code')).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign-in' }));
    expect(screen.getByLabelText('Enter your email')).toBeEnabled();
  });

  it('accepts a pasted code with grouping and leading zeroes', async () => {
    request.mockResolvedValueOnce({ status: 200, json: async () => ({}) });
    askForEmail();
    const input = await screen.findByLabelText('Eight-digit sign-in code');
    fireEvent.paste(input, { clipboardData: { getData: () => '0000-3456 ' } });
    expect(input).toHaveValue('00003456');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not claim delivery when the service is unavailable', async () => {
    request.mockResolvedValueOnce({ status: 503 });
    askForEmail();
    expect(await screen.findByRole('alert')).toHaveTextContent('temporarily unavailable');
    expect(screen.queryByLabelText('Eight-digit sign-in code')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Email me a code and link' })).toBeEnabled();
  });

  it('refuses to submit without CSRF protection', async () => {
    jest.mocked(getCsrfToken).mockResolvedValue(undefined);
    await expect(postEmail(address, target, link)).resolves.toEqual({ status: 503 });
    expect(request).not.toHaveBeenCalled();
  });

  it('clears malformed links without submitting them', () => {
    window.history.replaceState(
      {},
      '',
      `/auth/signin#email=${address}&token=${link}&token=${link}`,
    );
    expect(takeEmailLink()).toBeNull();
    expect(window.location.hash).toBe('');
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    '/api/auth/error?error=Verification',
    'https://other.example.org/balances',
    '//other.example.org',
    '/unexpected',
    undefined,
  ])('treats a successful response with an unexpected redirect as a failure (%s)', async (url) => {
    request.mockResolvedValue({ status: 200, json: async () => ({ url }) });
    await expect(postEmail(address, target, link)).resolves.toEqual({ status: 400 });
  });

  it('accepts only the requested local callback after verification', async () => {
    const absolute = window.location.origin + target;
    expect(localCallback(absolute, window.location.origin)).toBe(target);
    expect(localCallback('https://other.example.org', window.location.origin)).toBe('/balances');
    expect(localCallback('/a/..//other.example.org', window.location.origin)).toBe('/balances');
    request.mockResolvedValue({ status: 200, json: async () => ({ url: absolute }) });
    await expect(postEmail(address, target, link)).resolves.toEqual({ status: 200, url: target });
  });
});
