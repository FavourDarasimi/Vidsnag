import { createReadStream } from 'node:fs';
import path from 'node:path';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import crypto from 'node:crypto';
import { sanitizeFilename } from '../core/validate';

const objectPrefix = 'vidsnag/';
const defaultRetentionHours = 3;

let client: S3Client | null = null;

function getR2Client(): S3Client {
  if (client) return client;

  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error('R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY must be configured.');
  }

  client = new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });
  return client;
}

function getBucket(): string {
  const bucket = process.env.R2_BUCKET;
  if (!bucket) {
    throw new Error('R2_BUCKET must be configured.');
  }
  return bucket;
}

function getRetentionMs(): number {
  const configuredHours = Number(process.env.R2_RETENTION_HOURS ?? defaultRetentionHours);
  if (!Number.isFinite(configuredHours) || configuredHours <= 0) {
    throw new Error('R2_RETENTION_HOURS must be a positive number.');
  }
  return configuredHours * 60 * 60 * 1000;
}

function getLinkLifetimeSeconds(): number {
  return Math.floor(getRetentionMs() / 1000);
}

export function assertR2Configuration(): void {
  getR2Client();
  getBucket();
  getRetentionMs();
}

export async function uploadForTemporaryDownload(
  filePath: string,
  filename: string,
  contentType: string
): Promise<{ url: string; expiresAt: number }> {
  const s3 = getR2Client();
  const bucket = getBucket();
  const safeFilename = sanitizeFilename(filename);
  const key = `${objectPrefix}${crypto.randomUUID()}-${safeFilename}`;
  const dispositionFilename = safeFilename.replace(/["\\]/g, '_');

  const upload = new Upload({
    client: s3,
    params: {
      Bucket: bucket,
      Key: key,
      Body: createReadStream(filePath),
      ContentType: contentType,
      ContentDisposition: `attachment; filename="${dispositionFilename}"`,
    },
    queueSize: 1,
    partSize: 8 * 1024 * 1024,
    leavePartsOnError: false,
  });
  await upload.done();

  const expiresIn = getLinkLifetimeSeconds();
  const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;
  const url = await getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentDisposition: `attachment; filename="${dispositionFilename}"`,
    }),
    { expiresIn }
  );
  return { url, expiresAt };
}

export async function deleteExpiredR2Objects(): Promise<number> {
  const s3 = getR2Client();
  const bucket = getBucket();
  const cutoff = Date.now() - getRetentionMs();
  let continuationToken: string | undefined;
  let deletedCount = 0;

  do {
    const page = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: objectPrefix,
        ContinuationToken: continuationToken,
      })
    );
    const expired = (page.Contents ?? []).flatMap((object) =>
      object.Key && object.LastModified && object.LastModified.getTime() < cutoff
        ? [{ Key: object.Key }]
        : []
    );

    if (expired.length > 0) {
      const deleted = await s3.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: expired, Quiet: true },
        })
      );
      if (deleted.Errors?.length) {
        throw new Error(`R2 failed to delete ${deleted.Errors.length} expired file(s).`);
      }
      deletedCount += expired.length;
    }

    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);

  return deletedCount;
}

export function startR2CleanupScheduler(): () => void {
  const cleanup = () => {
    void deleteExpiredR2Objects().catch((error: unknown) => {
      console.error('[r2-cleanup] Failed to remove expired objects:', error);
    });
  };

  cleanup();
  const timer = setInterval(cleanup, 10 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}

export function getDownloadDirectory(): string {
  return path.resolve(process.env.DOWNLOAD_DIR || '/tmp/vidsnag-downloads');
}
