import { createClient } from '@/utils/supabase/server';
import { NextResponse } from 'next/server';
import { NextRequest } from 'next/server';
import { safeNextPath } from '../../../lib/auth-next';

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get('code');
  // Same-origin relative path only; anything else (absolute URL, //host, /\\host) becomes '/'.
  const next = safeNextPath(requestUrl.searchParams.get('next'), '/');

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      console.error('[auth/callback] Code exchange failed:', error.message);
      const loginUrl = new URL('/login', requestUrl.origin);
      loginUrl.searchParams.set('error', 'auth_failed');
      loginUrl.searchParams.set('message', error.message);
      return NextResponse.redirect(loginUrl);
    }
  } else {
    const loginUrl = new URL('/login', requestUrl.origin);
    loginUrl.searchParams.set('error', 'no_code');
    return NextResponse.redirect(loginUrl);
  }

  const destination = new URL(next, requestUrl.origin);
  // Belt and braces: never leave this origin.
  if (destination.origin !== requestUrl.origin) {
    return NextResponse.redirect(new URL('/', requestUrl.origin));
  }
  return NextResponse.redirect(destination);
}
