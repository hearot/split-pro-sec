import { type NextRequest, NextResponse } from 'next/server';
import { getSupportedLanguages } from '~/utils/i18n/client';

const PUBLIC_FILE = /\.(.*)$/;
const locales = new Set(getSupportedLanguages().map(({ code }) => code));

export function proxy(req: NextRequest) {
  if (
    req.nextUrl.pathname.startsWith('/_next') ||
    req.nextUrl.pathname.includes('/api/') ||
    PUBLIC_FILE.test(req.nextUrl.pathname)
  ) {
    return undefined;
  }

  if (req.nextUrl.pathname.startsWith('/pt')) {
    return NextResponse.redirect(
      new URL(req.nextUrl.pathname.replace('/pt', '/pt-PT') + req.nextUrl.search, req.url),
    );
  }

  if (req.nextUrl.locale === 'default') {
    // Fragments survive redirects. Keep the entire path on this origin.
    const preference = req.cookies.get('NEXT_LOCALE')?.value;
    const locale = preference && locales.has(preference) ? preference : 'en';

    return NextResponse.redirect(
      new URL(`/${locale}${req.nextUrl.pathname}${req.nextUrl.search}`, req.url),
    );
  }

  return undefined;
}
