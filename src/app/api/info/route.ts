import { NextRequest, NextResponse } from 'next/server';
import { apiRateLimiter, getVideoInfo, urlSchema } from '@/core';
import { createBackendHeaders, getBackendBaseUrl } from '@/server/backend-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!process.env.PXXL_API_URL && !process.env.NEXT_PUBLIC_BACKEND_URL) {
    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      req.headers.get('x-real-ip') ||
      '127.0.0.1';
    const rateLimit = apiRateLimiter.check(clientIp);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many requests. Please wait ${Math.ceil(rateLimit.resetMs / 1000)} seconds before trying again.`,
        },
        { status: 429 }
      );
    }

    try {
      const body = await req.json();
      if (!body || typeof body.url !== 'string') {
        return NextResponse.json(
          { success: false, error: 'Please provide a valid video URL.' },
          { status: 400 }
        );
      }

      const validation = urlSchema.safeParse(body.url);
      if (!validation.success) {
        return NextResponse.json(
          { success: false, error: validation.error.issues[0]?.message || 'Invalid URL' },
          { status: 400 }
        );
      }

      const info = await getVideoInfo(validation.data);
      return NextResponse.json({ success: true, data: info });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to retrieve video information.';
      return NextResponse.json({ success: false, error: message }, { status: 400 });
    }
  }

  try {
    const response = await fetch(`${getBackendBaseUrl()}/api/info`, {
      method: 'POST',
      headers: createBackendHeaders({ 'Content-Type': 'application/json' }),
      body: await req.text(),
      cache: 'no-store',
    });
    const body = await response.json();
    return NextResponse.json(body, { status: response.status, headers: { 'Cache-Control': 'no-store' } });
  } catch (err: unknown) {
    console.error('[info] Could not retrieve metadata from the Pxxl backend:', err);
    return NextResponse.json(
      {
        success: false,
        error: 'The downloader backend could not be reached.',
      },
      { status: 503 }
    );
  }
}
