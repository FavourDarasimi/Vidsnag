import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  apiRateLimiter,
  checkSystemDependencies,
  cleanupOldDownloads,
  downloadOptionsSchema,
  downloadQueue,
  downloadVideo,
  getVideoInfo,
  resolveSafePath,
  urlSchema,
} from '../core';
import { getBearerToken, signToken, verifyToken } from './security';
import {
  assertR2Configuration,
  getDownloadDirectory,
  startR2CleanupScheduler,
} from './r2';
import { assertTelegramConfiguration, startTelegramBot } from './telegram';

const defaultFileRetentionHours = 3;
const requestBodyLimit = 32 * 1024;
const heartbeatIntervalMs = 20_000;

function fileRetentionHours(): number {
  const value = Number(process.env.FILE_RETENTION_HOURS ?? defaultFileRetentionHours);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error('FILE_RETENTION_HOURS must be a positive number.');
  }
  return value;
}

function setCorsHeaders(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin;
  const allowedOrigin = process.env.WEB_ORIGIN;

  if (origin && allowedOrigin && origin === allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    res.setHeader('Vary', 'Origin');
  }

  if (req.method !== 'OPTIONS') return false;
  if (!origin || !allowedOrigin || origin !== allowedOrigin) {
    res.writeHead(403).end();
    return true;
  }
  res.writeHead(204).end();
  return true;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > requestBodyLimit) {
      throw Object.assign(new Error('Request body is too large.'), { statusCode: 413 });
    }
    chunks.push(buffer);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { statusCode: 400 });
  }
}

function authorizeWebsite(req: IncomingMessage): boolean {
  if (req.headers.origin && req.headers.origin !== process.env.WEB_ORIGIN) {
    return false;
  }
  try {
    const claims = verifyToken(getBearerToken(req.headers.authorization));
    return claims.scope === 'web';
  } catch {
    return false;
  }
}

function getClientIdentifier(req: IncomingMessage): string {
  const forwardedFor = req.headers['x-forwarded-for'];
  const firstForwarded = Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor?.split(',')[0];
  return firstForwarded?.trim() || req.socket.remoteAddress || 'unknown';
}

function checkRateLimit(req: IncomingMessage, res: ServerResponse): boolean {
  const result = apiRateLimiter.check(getClientIdentifier(req));
  if (result.allowed) return true;

  sendJson(res, 429, {
    success: false,
    error: `Too many requests. Retry in ${Math.ceil(result.resetMs / 1000)} seconds.`,
  });
  return false;
}

function getDownloadFile(downloadId: string): { filePath: string; filename: string } | null {
  const downloadDir = getDownloadDirectory();
  if (!existsSync(downloadDir)) return null;

  const entry = readdirSync(downloadDir).find((name) => name.startsWith(`${downloadId}_`));
  if (!entry) return null;

  const filePath = resolveSafePath(downloadDir, entry);
  if (!existsSync(filePath) || !statSync(filePath).isFile()) return null;
  return { filePath, filename: path.basename(entry).slice(downloadId.length + 1) };
}

function serveFile(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const match = url.pathname.match(/^\/api\/files\/([a-zA-Z0-9_-]+)$/);
  const downloadId = match?.[1];
  if (!downloadId) {
    sendJson(res, 400, { error: 'Invalid file identifier.' });
    return;
  }

  try {
    const claims = verifyToken(url.searchParams.get('token') || '');
    if (claims.scope !== 'file' || claims.fileId !== downloadId) {
      sendJson(res, 403, { error: 'Invalid file access token.' });
      return;
    }
  } catch {
    sendJson(res, 403, { error: 'File link is invalid or has expired.' });
    return;
  }

  const file = getDownloadFile(downloadId);
  if (!file) {
    sendJson(res, 404, { error: 'File not found or retention period has expired.' });
    return;
  }

  const stats = statSync(file.filePath);
  const asciiFilename = file.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  const encodedFilename = encodeURIComponent(file.filename);
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(stats.size),
    'Content-Disposition': `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodedFilename}`,
    'Cache-Control': 'private, no-store',
  });

  const stream = createReadStream(file.filePath);
  stream.on('error', (error) => {
    console.error('[files] Failed while streaming a download:', error);
    if (!res.headersSent) sendJson(res, 500, { error: 'Failed to read the downloaded file.' });
    else res.destroy(error);
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

async function handleInfo(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!authorizeWebsite(req)) {
    sendJson(res, 401, { success: false, error: 'A valid website session is required.' });
    return;
  }
  if (!checkRateLimit(req, res)) return;

  try {
    const body = await readJson(req);
    if (typeof body !== 'object' || body === null || !('url' in body) || typeof body.url !== 'string') {
      sendJson(res, 400, { success: false, error: 'Please provide a valid video URL.' });
      return;
    }
    const parsedUrl = urlSchema.safeParse(body.url);
    if (!parsedUrl.success) {
      sendJson(res, 400, { success: false, error: parsedUrl.error.issues[0]?.message || 'Invalid URL.' });
      return;
    }

    const info = await getVideoInfo(parsedUrl.data);
    sendJson(res, 200, { success: true, data: info });
  } catch (error: unknown) {
    const status = typeof error === 'object' && error !== null && 'statusCode' in error
      ? Number(error.statusCode)
      : 400;
    sendJson(res, status, {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to retrieve video information.',
    });
  }
}

function sendSse(res: ServerResponse, event: string, data: Record<string, unknown>): void {
  if (!res.writableEnded && !res.destroyed) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

async function handleDownload(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!authorizeWebsite(req)) {
    sendJson(res, 401, { error: 'A valid website session is required.' });
    return;
  }
  if (!checkRateLimit(req, res)) return;

  let body: unknown;
  try {
    body = await readJson(req);
  } catch (error: unknown) {
    const status = typeof error === 'object' && error !== null && 'statusCode' in error
      ? Number(error.statusCode)
      : 400;
    sendJson(res, status, { error: error instanceof Error ? error.message : 'Invalid request.' });
    return;
  }

  const parsed = downloadOptionsSchema.safeParse(body);
  if (!parsed.success) {
    sendJson(res, 400, { error: parsed.error.issues[0]?.message || 'Invalid download parameters.' });
    return;
  }

  const { url, format, quality } = parsed.data;
  const downloadId = crypto.randomUUID();
  const abortController = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) abortController.abort();
  };
  res.on('close', onClose);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform, no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(': keep-alive\n\n');
  }, heartbeatIntervalMs);
  heartbeat.unref();

  let releaseSlot: (() => void) | undefined;
  try {
    cleanupOldDownloads(getDownloadDirectory(), fileRetentionHours());
    if (downloadQueue.active >= downloadQueue.max) {
      sendSse(res, 'progress', {
        downloadId,
        status: 'starting',
        percent: 0,
        speed: '',
        eta: '',
        message: `Waiting in queue (${downloadQueue.pending + 1} waiting)…`,
      });
    }

    releaseSlot = await downloadQueue.acquire(abortController.signal);
    sendSse(res, 'progress', {
      downloadId,
      status: 'starting',
      percent: 0,
      speed: '',
      eta: '',
      message: 'Connecting to media server…',
    });

    const result = await downloadVideo({
      url,
      format,
      quality,
      downloadId,
      outputDir: getDownloadDirectory(),
      signal: abortController.signal,
      onProgress: (event) => sendSse(res, 'progress', { ...event }),
    });

    const fileToken = signToken(
      { scope: 'file', fileId: downloadId },
      Math.floor(fileRetentionHours() * 60 * 60)
    );
    sendSse(res, 'complete', {
      downloadId,
      filename: result.filename,
      fileSize: result.fileSize,
      mimeType: result.mimeType,
      downloadUrl: `/api/files/${downloadId}?token=${encodeURIComponent(fileToken)}`,
    });
  } catch (error: unknown) {
    if (!abortController.signal.aborted) {
      sendSse(res, 'error', {
        downloadId,
        message: error instanceof Error ? error.message : 'Download failed.',
      });
    }
  } finally {
    clearInterval(heartbeat);
    res.off('close', onClose);
    releaseSlot?.();
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (setCorsHeaders(req, res)) return;
  const url = new URL(req.url || '/', 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/health') {
    const dependencies = await checkSystemDependencies();
    sendJson(res, 200, {
      status: dependencies.allSatisfied ? 'healthy' : 'degraded',
      dependencies: {
        ytDlp: { available: dependencies.ytDlp.available, version: dependencies.ytDlp.version },
        ffmpeg: { available: dependencies.ffmpeg.available, version: dependencies.ffmpeg.version },
      },
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/info') {
    await handleInfo(req, res);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/download') {
    await handleDownload(req, res);
    return;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/api/files/')) {
    serveFile(req, res, url);
    return;
  }

  sendJson(res, 404, { error: 'Not found.' });
}

function startServer(): Promise<ReturnType<typeof createServer>> {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a valid TCP port.');
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      console.error('[http] Request failed:', error);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'An internal server error occurred.' });
      } else {
        res.destroy(error instanceof Error ? error : undefined);
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      server.off('error', reject);
      console.log(`[http] Listening on port ${port}.`);
      resolve(server);
    });
  });
}

async function main(): Promise<void> {
  if (!process.env.WEB_ORIGIN) {
    throw new Error('WEB_ORIGIN must be set to the exact Vercel website origin.');
  }
  if (!process.env.BACKEND_AUTH_SECRET || Buffer.byteLength(process.env.BACKEND_AUTH_SECRET) < 32) {
    throw new Error('BACKEND_AUTH_SECRET must be set to at least 32 bytes.');
  }
  fileRetentionHours();
  assertR2Configuration();
  assertTelegramConfiguration();

  mkdirSync(getDownloadDirectory(), { recursive: true });
  cleanupOldDownloads(getDownloadDirectory(), fileRetentionHours());
  const downloadCleanup = setInterval(
    () => cleanupOldDownloads(getDownloadDirectory(), fileRetentionHours()),
    10 * 60 * 1000
  );
  downloadCleanup.unref();
  const stopR2Cleanup = startR2CleanupScheduler();
  const server = await startServer();
  let shuttingDown = false;
  let stopTelegramBot = () => {};

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopTelegramBot();
    stopR2Cleanup();
    clearInterval(downloadCleanup);
    server.close((error) => {
      if (error) {
        console.error('[server] Failed to close HTTP server cleanly:', error);
        process.exitCode = 1;
      }
    });
  };

  stopTelegramBot = startTelegramBot((error) => {
    console.error('[server] Telegram polling failed; shutting down:', error);
    process.exitCode = 1;
    shutdown();
  });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((error: unknown) => {
  console.error('[server] Startup failed:', error);
  process.exitCode = 1;
});
