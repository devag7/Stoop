import { type NextRequest, NextResponse } from 'next/server';

/**
 * Pages inside a workspace send a visitor with no session to sign-in before
 * anything renders, with the page they asked for kept in `next`.
 *
 * A presence check only, on the cookie `@supabase/ssr` writes (whole, or split
 * into `.0`, `.1`… when large). Whether the session is valid is the API's
 * call on every request; this only spares a signed-out visitor a blank shell
 * and a burst of refused requests. An expired token with its refresh token is
 * still present, and the browser refreshes it as the page loads.
 */
const COOKIE = 'sb-stoop-auth-token';

export function middleware(request: NextRequest) {
  const signedIn = request.cookies
    .getAll()
    .some(({ name }) => name === COOKIE || name.startsWith(`${COOKIE}.`));
  if (signedIn) return NextResponse.next();

  const target = new URL('/sign-in', request.url);
  target.searchParams.set('next', `${request.nextUrl.pathname}${request.nextUrl.search}`);
  return NextResponse.redirect(target);
}

export const config = { matcher: ['/w', '/w/:path*'] };
