import { NextResponse } from 'next/server';
import { checkSystemDependencies } from '@/core';
import { getBackendBaseUrl } from '@/server/backend-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  if (!process.env.PXXL_API_URL && !process.env.NEXT_PUBLIC_BACKEND_URL) {
    const deps = await checkSystemDependencies();
    return NextResponse.json({
      status: deps.allSatisfied ? 'healthy' : 'degraded',
      dependencies: deps,
    });
  }

  try {
    const response = await fetch(`${getBackendBaseUrl()}/health`, { cache: 'no-store' });
    const body = await response.json();
    return NextResponse.json(body, { status: response.status, headers: { 'Cache-Control': 'no-store' } });
  } catch (error: unknown) {
    console.error('[health] Could not reach the Pxxl backend:', error);
    return NextResponse.json(
      { status: 'unavailable', message: 'The downloader backend could not be reached.' },
      { status: 503 }
    );
  }
}
