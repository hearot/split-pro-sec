import { REGEXP_ONLY_DIGITS } from 'input-otp';
import { useTranslation } from 'next-i18next';
import { type FC, type FormEvent, useState } from 'react';

import { Button } from '~/components/ui/button';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '~/components/ui/input-otp';
import { type EmailChallenge, postEmail } from '~/utils/emailSignIn';

interface VerificationStepProps {
  feedbackEmail?: string;
  challenge: EmailChallenge;
  onBack: () => void;
}

const VerificationStep: FC<VerificationStepProps> = ({ feedbackEmail, challenge, onBack }) => {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');

  // This component lives in pages/ and can also be requested without sign-in state.
  if (!challenge) {
    return null;
  }

  const { email, callbackUrl, linkToken, mailLimited } = challenge;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) {
      return;
    }
    if (!linkToken && !/^[0-9]{8}$/.test(code)) {
      setNotice(t('errors.otp_invalid'));
      return;
    }
    setPending(true);
    setNotice('');
    const response = await postEmail(email, callbackUrl, linkToken ?? code);
    if (200 === response.status) {
      window.location.replace(response.url ?? callbackUrl);
      return;
    }
    setPending(false);
    if (429 === response.status) {
      setNotice(
        response.minutes
          ? t('auth.retry_minutes', { minutes: response.minutes })
          : t('auth.attempts_limited'),
      );
      return;
    }
    setCode('');
    setNotice(t(400 === response.status ? 'auth.invalid_link' : 'auth.unavailable'));
  };

  return (
    <section className="flex min-h-full flex-col items-center justify-center px-3 py-8 lg:justify-start lg:pt-20">
      <div className="w-full max-w-[300px] text-center">
        <p className="text-primary text-3xl">split-pro-sec</p>
        <h1 className="mt-8 text-xl font-medium">
          {linkToken ? t('auth.confirm_link') : t('auth.check_inbox')}
        </h1>
        <p className="mt-3 text-sm wrap-anywhere">
          {linkToken ? t('auth.confirm_address', { email }) : t('auth.code_instructions')}
        </p>
        {mailLimited && (
          <p role="alert" className="mt-4 text-sm">
            {t('auth.mail_limited')}
            {challenge.retryMinutes
              ? ` ${t('auth.retry_minutes', { minutes: challenge.retryMinutes })}`
              : null}
          </p>
        )}

        <form method="post" onSubmit={submit} className="mt-6 space-y-5">
          {!linkToken && (
            <InputOTP
              aria-label={t('auth.otp_label')}
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={8}
              pattern={REGEXP_ONLY_DIGITS}
              pasteTransformer={(value) => value.replace(/[\s-]/g, '')}
              autoFocus
              value={code}
              readOnly={pending}
              onChange={setCode}
              containerClassName="justify-center"
            >
              {[0, 4].map((start) => (
                <InputOTPGroup key={start}>
                  {[0, 1, 2, 3].map((index) => (
                    <InputOTPSlot
                      key={index}
                      className="w-[min(10vw,36px)] text-lg tabular-nums"
                      index={start + index}
                    />
                  ))}
                </InputOTPGroup>
              ))}
            </InputOTP>
          )}
          <p className="text-muted-foreground text-sm">{t('auth.expiry')}</p>
          {notice && (
            <p role="alert" className="text-sm">
              {notice}
            </p>
          )}
          <Button className="w-full" type="submit" disabled={pending}>
            {pending ? t('auth.checking') : t('auth.confirm_link')}
          </Button>
        </form>

        <Button
          className="mt-3 w-full"
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={onBack}
        >
          {t('auth.start_again')}
        </Button>
        {feedbackEmail && (
          <p className="text-muted-foreground mt-6 text-sm">
            {t('auth.trouble_logging_in')}{' '}
            <a className="underline" href={`mailto:${feedbackEmail}`}>
              {feedbackEmail}
            </a>
          </p>
        )}
      </div>
    </section>
  );
};

export default VerificationStep;
