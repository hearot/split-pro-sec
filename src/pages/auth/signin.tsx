import { zodResolver } from '@hookform/resolvers/zod';
import {
  SiAuth0,
  SiAuthelia,
  SiAuthentik,
  SiGithub,
  SiGitlab,
  SiGoogle,
  SiKeycloak,
} from '@icons-pack/react-simple-icons';
import { type GetServerSideProps, type NextPage } from 'next';
import { type ClientSafeProvider, getProviders, signIn } from 'next-auth/react';
import { type TFunction, useTranslation } from 'next-i18next';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { LanguageSelector } from '~/components/LanguageSelector';
import { Button } from '~/components/ui/button';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormMessage,
} from '~/components/ui/form';
import { Input } from '~/components/ui/input';
import { LoadingSpinner } from '~/components/ui/spinner';
import { env } from '~/env';
import { getServerAuthSession } from '~/server/auth';
import { type EmailChallenge, localCallback, postEmail, takeEmailLink } from '~/utils/emailSignIn';
import { customServerSideTranslations } from '~/utils/i18n/server';
import VerificationStep from './VerificationStep';

const providerSvgs = {
  github: <SiGithub />,
  google: <SiGoogle />,
  authentik: <SiAuthentik />,
  authelia: <SiAuthelia />,
  auth0: <SiAuth0 />,
  keycloak: <SiKeycloak />,
  gitlab: <SiGitlab />,
};

const providerTypeGuard = (providerId: string): providerId is keyof typeof providerSvgs =>
  providerId in providerSvgs;

const emailSchema = (t: TFunction) =>
  z.object({
    email: z
      .string({
        error: (issue) => (undefined === issue.input ? t('errors.email_required') : undefined),
      })
      .trim()
      .email({ message: t('errors.email_invalid') }),
  });

type EmailFormValues = z.infer<ReturnType<typeof emailSchema>>;

const Home: NextPage<{
  error: string;
  feedbackEmail: string;
  providers: ClientSafeProvider[];
  callbackUrl: string;
  oauthAutoRedirect: boolean;
  signedIn: boolean;
}> = ({
  error,
  providers: serverProviders,
  feedbackEmail,
  callbackUrl,
  oauthAutoRedirect,
  signedIn,
}) => {
  const { t } = useTranslation();
  const [challenge, setChallenge] = useState<EmailChallenge | null>(null);
  const [linkChecked, setLinkChecked] = useState(false);
  const [notice, setNotice] = useState('');
  const [providers, setProviders] = useState<ClientSafeProvider[]>(serverProviders);
  const [isLoadingProviders, setIsLoadingProviders] = useState(false);

  const emailForm = useForm<EmailFormValues>({
    resolver: zodResolver(emailSchema(t)),
    defaultValues: {
      email: '',
    },
  });

  useEffect(() => {
    const readLink = () => {
      const hasFragment = Boolean(window.location.hash);
      const link = takeEmailLink();
      if (signedIn) {
        // HTTP redirects can carry the original fragment to the destination.
        window.location.replace(callbackUrl);
        return;
      }
      if (hasFragment) {
        setChallenge(link);
        setNotice(link ? '' : t('auth.invalid_link'));
      }
      setLinkChecked(true);
    };
    readLink();
    window.addEventListener('hashchange', readLink);
    return () => window.removeEventListener('hashchange', readLink);
  }, [callbackUrl, signedIn, t]);

  // Client-side fallback for getProviders when server-side call fails
  useEffect(() => {
    if (signedIn || serverProviders.length > 0) {
      return;
    }

    void (async () => {
      setIsLoadingProviders(true);
      try {
        const clientProviders = await getProviders();
        if (clientProviders && Object.keys(clientProviders).length > 0) {
          setProviders(Object.values(clientProviders));
        } else {
          throw new Error('No providers returned from getProviders()');
        }
      } catch {
        toast.error(t('errors.no_providers'), { duration: 8000 });
      } finally {
        setIsLoadingProviders(false);
      }
    })();
  }, [serverProviders.length, signedIn, t]);

  useEffect(() => {
    if (error) {
      if ('SignupDisabled' === error) {
        toast.error(t('errors.signup_disabled'), { duration: 5000 });
      } else if ('SessionRequired' === error) {
        return;
      } else {
        toast.error(t('errors.signin_failed'));
      }
    }
  }, [error, t]);

  useEffect(() => {
    const oauthProviders = providers.filter((provider) => 'oauth' === provider.type);
    // SessionRequired indicates an unauthenticated route redirect, not a failed sign-in.
    const hasSignInError = Boolean(error && 'SessionRequired' !== error);
    const shouldAutoRedirect =
      oauthAutoRedirect && !hasSignInError && 1 === oauthProviders.length && 1 === providers.length;

    const oauthProvider = oauthProviders[0];
    if (linkChecked && shouldAutoRedirect && oauthProvider && !challenge && !isLoadingProviders) {
      void signIn(oauthProvider.id, { callbackUrl }).catch(() => {
        toast.error(t('errors.signin_failed'));
      });
    }
  }, [
    oauthAutoRedirect,
    error,
    challenge,
    linkChecked,
    providers,
    isLoadingProviders,
    callbackUrl,
    t,
  ]);

  const onEmailSubmit = async ({ email: input }: EmailFormValues) => {
    const email = input.toLowerCase();
    setNotice('');
    const response = await postEmail(email, callbackUrl);
    if (200 === response.status || 429 === response.status) {
      // A refused resend leaves any existing code usable.
      setChallenge({
        email,
        callbackUrl,
        mailLimited: 429 === response.status,
        retryMinutes: 429 === response.status ? response.minutes : undefined,
      });
      return;
    }
    setNotice(t(400 === response.status ? 'errors.email_invalid' : 'auth.unavailable'));
  };

  const handleProviderSignIn = useCallback(
    (providerId: string) => () => signIn(providerId, { callbackUrl }),
    [callbackUrl],
  );

  const renderField = useCallback(
    ({ field: formField }: any) => (
      <FormItem>
        <FormControl>
          <Input
            aria-label={t('auth.email_placeholder')}
            autoComplete="email"
            readOnly={emailForm.formState.isSubmitting}
            placeholder={t('auth.email_placeholder')}
            className="w-[300px] text-lg"
            type="email"
            {...formField}
          />
        </FormControl>
        <FormDescription />
        <FormMessage />
      </FormItem>
    ),
    [emailForm.formState.isSubmitting, t],
  );

  const feedbackEmailLink = useMemo(() => `mailto:${feedbackEmail}`, [feedbackEmail]);

  if (signedIn || !linkChecked) {
    return <LoadingSpinner className="mx-auto mt-20 size-8" />;
  }

  if (challenge) {
    return (
      <VerificationStep
        feedbackEmail={feedbackEmail}
        challenge={challenge}
        onBack={() => setChallenge(null)}
      />
    );
  }

  return (
    <>
      <section className="flex h-full flex-col justify-center lg:justify-normal">
        <div className="flex flex-col items-center lg:mt-20">
          <div className="mb-5 flex items-center gap-4">
            <p className="text-primary text-3xl">split-pro-sec</p>
          </div>
          <div className="mb-10 flex items-center gap-4">
            <LanguageSelector />
          </div>

          {isLoadingProviders ? (
            <div className="flex h-[200px] w-[300px] items-center justify-center">
              <LoadingSpinner className="h-8 w-8" />
            </div>
          ) : (
            <>
              {providers.length === 0 ? (
                <div className="text-muted-foreground flex w-[300px] flex-col items-center gap-4 text-center">
                  <p className="text-lg font-semibold">{t('auth.no_providers_configured')}</p>
                  <p className="text-sm">
                    {t('auth.no_providers_instructions')}{' '}
                    <a
                      className="text-primary underline"
                      href="https://github.com/hearot/split-pro-sec#nixos"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t('auth.setup_instructions')}
                    </a>
                    .
                  </p>
                </div>
              ) : (
                <>
                  {providers
                    .filter((provider) => 'email' !== provider.id)
                    .map((provider) => (
                      <Button
                        className="mx-auto my-2 flex w-[300px] items-center gap-3 bg-white text-gray-950 hover:bg-gray-100 focus:bg-gray-100"
                        onClick={handleProviderSignIn(provider.id)}
                        key={provider.id}
                      >
                        {providerTypeGuard(provider.id) && providerSvgs[provider.id]}
                        {t('auth.continue_with', { provider: provider.name })}
                      </Button>
                    ))}
                  {providers && 2 === providers.length && (
                    <div className="mt-6 flex w-[300px] items-center justify-between gap-2">
                      <p className="bg-background z-10 ml-[150px] -translate-x-1/2 px-4 text-sm">
                        {t('ui.or')}
                      </p>
                      <div className="absolute h-px w-[300px] bg-linear-to-r from-zinc-800 via-zinc-300 to-zinc-800" />
                    </div>
                  )}
                  {providers.find((provider) => 'email' === provider.id) ? (
                    <>
                      <Form {...emailForm}>
                        <form
                          method="post"
                          onSubmit={emailForm.handleSubmit(onEmailSubmit)}
                          className="mt-6 space-y-8"
                        >
                          <FormField
                            control={emailForm.control}
                            name="email"
                            render={renderField}
                          />
                          {notice && (
                            <p role="alert" className="w-[300px] text-sm">
                              {notice}
                            </p>
                          )}
                          <Button
                            className="mt-6 w-[300px]"
                            type="submit"
                            disabled={emailForm.formState.isSubmitting}
                          >
                            {emailForm.formState.isSubmitting
                              ? t('auth.sending')
                              : t('auth.send_magic_link')}
                          </Button>
                        </form>
                      </Form>
                    </>
                  ) : null}
                </>
              )}
              {feedbackEmail && (
                <p className="text-muted-foreground mt-6 w-[300px] text-center text-sm">
                  {t('auth.trouble_logging_in')}
                  <br />
                  {/* oxlint-disable-next-line next/no-html-link-for-pages */}
                  <a className="underline" href={feedbackEmailLink}>
                    {feedbackEmail ?? ''}
                  </a>
                </p>
              )}
            </>
          )}
        </div>
      </section>
    </>
  );
};

export default Home;

export const getServerSideProps: GetServerSideProps = async (context) => {
  context.res.setHeader('Cache-Control', 'private, no-store');
  context.res.setHeader('Referrer-Policy', 'no-referrer');
  const session = await getServerAuthSession(context);
  const { callbackUrl, error } = context.query;
  const homepage = '/home' === env.DEFAULT_HOMEPAGE ? '/balances' : env.DEFAULT_HOMEPAGE;
  const destination = 'string' === typeof callbackUrl && callbackUrl ? callbackUrl : homepage;
  const providers = session ? null : await getProviders().catch(() => null);

  return {
    props: {
      ...(await customServerSideTranslations(context.locale, ['common'])),
      error: typeof error === 'string' ? error : '',
      feedbackEmail: env.FEEDBACK_EMAIL ?? '',
      providers: Object.values(providers ?? {}),
      signedIn: Boolean(session),
      callbackUrl: localCallback(destination, env.NEXTAUTH_URL),
      oauthAutoRedirect: env.OAUTH_AUTO_REDIRECT,
    },
  };
};
