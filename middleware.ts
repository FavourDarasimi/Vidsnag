import { NextRequest, NextResponse } from 'next/server';

function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  let difference = leftBytes.length ^ rightBytes.length;
  const length = Math.max(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index++) {
    difference |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  }
  return difference === 0;
}

function unauthorized(): NextResponse {
  return new NextResponse('Authentication required.', {
    status: 401,
    headers: {
      'WWW-Authenticate': 'Basic realm="Vidsnag", charset="UTF-8"',
      'Cache-Control': 'no-store',
    },
  });
}

export function middleware(req: NextRequest) {
  const origin = req.headers.get('origin');
  const fetchSite = req.headers.get('sec-fetch-site');
  if (
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
    (fetchSite === 'cross-site' ||
      (process.env.NODE_ENV === 'production' &&
        (!process.env.WEB_ORIGIN || origin !== process.env.WEB_ORIGIN)))
  ) {
    return new NextResponse('Cross-origin request rejected.', {
      status: 403,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const expectedPassword = process.env.WEBSITE_PASSWORD;
  if (!expectedPassword) {
    if (process.env.NODE_ENV !== 'production') return NextResponse.next();
    return new NextResponse('WEBSITE_PASSWORD is not configured.', {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const authorization = req.headers.get('authorization');
  if (!authorization?.startsWith('Basic ')) return unauthorized();

  let credentials: string;
  try {
    const binary = atob(authorization.slice(6));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    credentials = new TextDecoder().decode(bytes);
  } catch {
    return unauthorized();
  }

  const separator = credentials.indexOf(':');
  if (separator < 0) return unauthorized();

  const username = credentials.slice(0, separator);
  const password = credentials.slice(separator + 1);
  const expectedUsername = process.env.WEBSITE_USERNAME || 'vidsnag';
  if (!constantTimeEqual(username, expectedUsername) || !constantTimeEqual(password, expectedPassword)) {
    return unauthorized();
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)'],
};
