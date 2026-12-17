import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import {
  apiRateLimiter,
  cleanupOldDownloads,
  downloadOptionsSchema,
  downloadQueue,
  downloadVideo,
} from '@/core';
import { createBackendHeaders, getBackendBaseUrl } from '@/server/backend-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!process.env.PXXL_API_URL && !process.env.NEXT_PUBLIC_BACKEND_URL) {
    return startLocalDownload(req);
  }

  try {
    const response = await fetch(`${getBackendBaseUrl()}/api/download`, {
      method: 'POST',
      headers: createBackendHeaders({ 'Content-Type': 'application/json' }),
      body: await req.text(),
      signal: req.signal,
      cache: 'no-store',
    });
    return new Response(response.body, {
      status: response.status,
      headers: {
        'Content-Type': response.headers.get('Content-Type') || 'application/json; charset=utf-8',
        'Cache-Control': response.headers.get('Cache-Control') || 'no-store',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (error: unknown) {
    console.error('[download] Could not reach the Pxxl backend:', error);
    return NextResponse.json(
      { error: 'The downloader backend could not be reached.' },
      { status: 503 }
    );
  }
}

async function startLocalDownload(req: NextRequest): Promise<Response> {
  const clientIp =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    '127.0.0.1';
  const rateLimit = apiRateLimiter.check(clientIp);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: `Rate limit reached. Please wait ${Math.ceil(rateLimit.resetMs / 1000)}s.` },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
  }
  const parsed = downloadOptionsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid download parameters.' },
      { status: 400 }
    );
  }

  const { url, format, quality } = parsed.data;
  const downloadId = crypto.randomUUID();
  cleanupOldDownloads();
  const textEncoder = new TextEncoder();
  const abortController = new AbortController();
  req.signal.addEventListener('abort', () => abortController.abort(), { once: true });

  const stream = new ReadableStream({
    async start(controller) {
      let releaseSlot: (() => void) | undefined;
      const sendEvent = (event: string, data: Record<string, unknown>) => {
        if (!abortController.signal.aborted) {
          controller.enqueue(textEncoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        }
      };

      try {
        if (downloadQueue.active >= downloadQueue.max) {
          sendEvent('progress', {
            downloadId,
            status: 'starting',
            percent: 0,
            speed: '',
            eta: '',
            message: `Waiting for download slot (${downloadQueue.active}/${downloadQueue.max} active)...`,
          });
        }

        releaseSlot = await downloadQueue.acquire(abortController.signal);
        const result = await downloadVideo({
          url,
          format,
          quality,
          downloadId,
          signal: abortController.signal,
          onProgress: (event) => sendEvent('progress', { ...event }),
        });
        sendEvent('complete', {
          downloadId,
          filename: result.filename,
          fileSize: result.fileSize,
          mimeType: result.mimeType,
          downloadUrl: `/api/files/${downloadId}`,
        });
      } catch (error: unknown) {
        if (!abortController.signal.aborted) {
          sendEvent('error', {
            downloadId,
            message: error instanceof Error ? error.message : 'Download failed.',
          });
        }
      } finally {
        releaseSlot?.();
        if (!abortController.signal.aborted) controller.close();
      }
    },
    cancel() {
      abortController.abort();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform, no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
