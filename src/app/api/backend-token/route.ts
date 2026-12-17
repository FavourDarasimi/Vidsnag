import { NextRequest, NextResponse } from 'next/server';
import { signToken } from '@/server/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const configuredOrigin = process.env.WEB_ORIGIN;
  const requestOrigin = req.headers.get('origin');
  if (configuredOrigin && requestOrigin && requestOrigin !== configuredOrigin) {
    return NextResponse.json({ error: 'Forbidden origin.' }, { status: 403 });
  }

  try {
    const expiresInSeconds = 10 * 60;
    const token = signToken({ scope: 'web' }, expiresInSeconds);
    return NextResponse.json({
      token,
      expiresAt: Math.floor(Date.now() / 1000) + expiresInSeconds,
    }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error: unknown) {
    console.error('[backend-token] Could not issue a backend token:', error);
    return NextResponse.json(
      { error: 'The downloader backend is not configured correctly.' },
      { status: 503 }
    );
  }
}
