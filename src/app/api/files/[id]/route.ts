import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { resolveSafePath } from '@/core';
import { getBackendBaseUrl } from '@/server/backend-client';
import { signToken } from '@/server/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  const downloadId = params.id;
  if (!/^[a-zA-Z0-9_-]+$/.test(downloadId)) {
    return NextResponse.json({ error: 'Invalid file identifier.' }, { status: 400 });
  }

  if (!process.env.PXXL_API_URL && !process.env.NEXT_PUBLIC_BACKEND_URL) {
    return serveLocalFile(downloadId);
  }

  try {
    const token = signToken(
      { scope: 'file', fileId: downloadId },
      3 * 60 * 60
    );
    const fileUrl = new URL(`${getBackendBaseUrl()}/api/files/${downloadId}`);
    fileUrl.searchParams.set('token', token);
    const response = await fetch(fileUrl, { cache: 'no-store' });
    const headers = new Headers({
      'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream',
      'Content-Disposition': response.headers.get('Content-Disposition') || 'attachment',
      'Cache-Control': 'private, no-store',
    });
    const contentLength = response.headers.get('Content-Length');
    if (contentLength) headers.set('Content-Length', contentLength);
    return new Response(response.body, {
      status: response.status,
      headers,
    });
  } catch (error: unknown) {
    console.error('[files] Could not retrieve file from the Pxxl backend:', error);
    return NextResponse.json(
      { error: 'The downloader backend could not be reached.' },
      { status: 503 }
    );
  }
}

function serveLocalFile(downloadId: string): Response {
  const downloadDir = path.resolve(process.env.DOWNLOAD_DIR || './downloads');
  if (!fs.existsSync(downloadDir)) {
    return NextResponse.json({ error: 'Download directory not found.' }, { status: 404 });
  }

  const entry = fs.readdirSync(downloadDir).find((name) => name.startsWith(`${downloadId}_`));
  if (!entry) {
    return NextResponse.json({ error: 'File not found or retention period has expired.' }, { status: 404 });
  }

  try {
    const filePath = resolveSafePath(downloadDir, entry);
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      return NextResponse.json({ error: 'File could not be accessed.' }, { status: 404 });
    }
    const stats = fs.statSync(filePath);
    const filename = path.basename(entry).slice(downloadId.length + 1);
    const asciiFilename = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const encodedFilename = encodeURIComponent(filename);
    const stream = fs.createReadStream(filePath);
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(stats.size),
        'Content-Disposition': `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodedFilename}`,
        'Cache-Control': 'no-cache',
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to retrieve file.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
