import {
  ArrowRight,
  Banknote,
  Bell,
  DollarSign,
  FileUp,
  GitFork,
  Globe,
  Import,
  Landmark,
  type LucideIcon,
  Merge,
  RefreshCw,
  Split,
  Users,
} from 'lucide-react';
import { type GetServerSideProps } from 'next';
import Head from 'next/head';
import Link from 'next/link';
import { Trans, useTranslation } from 'next-i18next';
import { Button } from '~/components/ui/button';

import { LanguageSelector } from '~/components/LanguageSelector';
import { customServerSideTranslations } from '~/utils/i18n/server';
import { SiGithub } from '@icons-pack/react-simple-icons';

const FeatureRow = ({ children }: { children: React.ReactNode }) => (
  <div className="flex flex-col gap-20 lg:flex-row lg:gap-8">{children}</div>
);

const FeatureCard = ({
  icon: Icon,
  title,
  description,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
}) => (
  <div className="flex flex-col gap-1 lg:w-1/2">
    <div className="flex flex-row justify-center gap-1 lg:flex-col">
      <Icon className="text-primary size-6" />
      <p className="text-lg font-medium">{title}</p>
    </div>
    <p className="text-muted-foreground px-4 lg:px-0">{description}</p>
  </div>
);

const Home = () => {
  const { t } = useTranslation('home');

  return (
    <>
      <Head>
        <title>split-pro-sec</title>
        <meta name="description" content={t('meta.description')} />
      </Head>
      <main className="min-h-screen">
        <nav className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-4 px-5 py-5">
          <div className="flex items-center gap-2">
            <p className="text-2xl font-medium">split-pro-sec</p>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-sm sm:gap-8">
            <LanguageSelector />
            <Link href="/terms">{t('nav.terms')}</Link>
            <Link href="/privacy">{t('nav.privacy')}</Link>
          </div>
        </nav>
        <div className="mx-auto mt-12 w-full max-w-4xl px-5 lg:mt-20">
          <div className="mb-16 text-center lg:mb-24 lg:text-left">
            <h1 className="mx-auto max-w-3xl text-3xl leading-tight font-semibold text-balance lg:mx-0 lg:text-5xl">
              <Trans
                t={t}
                i18nKey="hero.title_rich"
                components={{ highlight: <span className="text-primary font-bold" /> }}
              />
            </h1>
            <h2 className="text-muted-foreground mt-5 lg:mt-8 lg:text-lg">
              <Trans
                t={t}
                i18nKey="hero.subtitle_rich"
                components={{
                  sourceLink: (
                    <a
                      className="text-primary hover:underline"
                      href="https://github.com/oss-apps/split-pro"
                      target="_blank"
                      rel="noreferrer"
                    />
                  ),
                }}
              />
            </h2>
            <div className="mt-8 flex flex-wrap justify-center gap-4 lg:justify-start">
              <Button asChild className="gap-2">
                <Link href="/auth/signin">
                  {t('hero.add_expense_button')} <ArrowRight size={15} />
                </Link>
              </Button>
              <Button asChild variant="outline" className="gap-2">
                <a href="https://github.com/hearot/split-pro-sec" target="_blank" rel="noreferrer">
                  <SiGithub className="size-4" /> {t('hero.star_github_button')}
                </a>
              </Button>
            </div>
          </div>
          <div className="flex flex-col gap-20 text-center lg:text-left">
            <p className="text-2xl">{t('features.title')}</p>

            <FeatureRow>
              <FeatureCard
                icon={Users}
                title={t('features.groups_and_friends.title')}
                description={t('features.groups_and_friends.description')}
              />
              <FeatureCard
                icon={Banknote}
                title={t('features.multiple_currencies.title')}
                description={t('features.multiple_currencies.description')}
              />
            </FeatureRow>

            <FeatureRow>
              <FeatureCard
                icon={Split}
                title={t('features.unequal_split.title')}
                description={t('features.unequal_split.description')}
              />
              <FeatureCard
                icon={Globe}
                title={t('features.pwa_support.title')}
                description={t('features.pwa_support.description')}
              />
            </FeatureRow>

            <FeatureRow>
              <FeatureCard
                icon={FileUp}
                title={t('features.upload_receipts.title')}
                description={t('features.upload_receipts.description')}
              />
              <FeatureCard
                icon={GitFork}
                title={t('features.open_source.title')}
                description={t('features.open_source.description')}
              />
            </FeatureRow>

            <FeatureRow>
              <FeatureCard
                icon={Import}
                title={t('features.import_splitwise.title')}
                description={t('features.import_splitwise.description')}
              />
              <FeatureCard
                icon={Bell}
                title={t('features.push_notifications.title')}
                description={t('features.push_notifications.description')}
              />
            </FeatureRow>

            <FeatureRow>
              <FeatureCard
                icon={Merge}
                title={t('features.debt_simplification.title')}
                description={t('features.debt_simplification.description')}
              />
              <FeatureCard
                icon={Globe}
                title={t('features.i18.title')}
                description={t('features.i18.description')}
              />
            </FeatureRow>

            <FeatureRow>
              <FeatureCard
                icon={DollarSign}
                title={t('features.currency_conversion.title')}
                description={t('features.currency_conversion.description')}
              />
              <FeatureCard
                icon={RefreshCw}
                title={t('features.recurring_transactions.title')}
                description={t('features.recurring_transactions.description')}
              />
            </FeatureRow>

            <FeatureRow>
              <FeatureCard
                icon={Landmark}
                title={t('features.bank_connection.title')}
                description={t('features.bank_connection.description')}
              />
            </FeatureRow>
          </div>

          <div className="mt-24 mb-20 flex flex-col gap-8 text-center lg:text-left">
            <div>
              {t('footer.built_by')}{' '}
              <a
                className="text-primary"
                href="https://koushik.dev"
                target="_blank"
                rel="noreferrer"
              >
                KM Koushik
              </a>
              ,{' '}
              <a
                className="text-primary"
                href="https://github.com/krokosik"
                target="_blank"
                rel="noreferrer"
              >
                krokosik
              </a>
            </div>
            <div className="flex justify-center gap-4 lg:justify-start">
              <a
                className="text-primary"
                href="https://github.com/oss-apps/split-pro"
                target="_blank"
                rel="noreferrer"
              >
                oss-apps/split-pro
              </a>
            </div>
          </div>
        </div>
      </main>
    </>
  );
};

export default Home;

export const getServerSideProps: GetServerSideProps = async (context) => ({
  props: await customServerSideTranslations(context.locale, ['home']),
});
