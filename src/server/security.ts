import { createHmac, timingSafeEqual } from 'node:crypto';

export interface SignedTokenPayload {
  aud: 'vidsnag';
  exp: number;
  iat: number;
  scope: 'web' | 'file';
  fileId?: string;
}

function isSignedTokenPayload(value: unknown): value is SignedTokenPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    'aud' in value &&
    value.aud === 'vidsnag' &&
    'iat' in value &&
    typeof value.iat === 'number' &&
    'exp' in value &&
    typeof value.exp === 'number' &&
    'scope' in value &&
    (value.scope === 'web' ||
      (value.scope === 'file' &&
        'fileId' in value &&
        typeof value.fileId === 'string' &&
        /^[a-zA-Z0-9_-]+$/.test(value.fileId)))
  );
}

function getSecret(): string {
  const secret = process.env.BACKEND_AUTH_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new Error('BACKEND_AUTH_SECRET must be set to at least 32 bytes.');
  }
  return secret;
}

export function signToken(
  claims: Pick<SignedTokenPayload, 'scope'> & Partial<Pick<SignedTokenPayload, 'fileId'>>,
  expiresInSeconds: number
): string {
  if (!Number.isSafeInteger(expiresInSeconds) || expiresInSeconds < 1) {
    throw new Error('Token lifetime must be a positive number of seconds.');
  }

  const now = Math.floor(Date.now() / 1000);
  const payload: SignedTokenPayload = {
    aud: 'vidsnag',
    iat: now,
    exp: now + expiresInSeconds,
    ...claims,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', getSecret()).update(encodedPayload).digest('base64url');
  return `${encodedPayload}.${signature}`;
}

export function verifyToken(token: string): SignedTokenPayload {
  if (token.length > 4096) {
    throw new Error('Invalid token.');
  }

  const [encodedPayload, providedSignature, extra] = token.split('.');
  if (!encodedPayload || !providedSignature || extra !== undefined) {
    throw new Error('Invalid token.');
  }

  const expectedSignature = createHmac('sha256', getSecret())
    .update(encodedPayload)
    .digest('base64url');
  const expectedBuffer = Buffer.from(expectedSignature);
  const providedBuffer = Buffer.from(providedSignature);
  if (
    expectedBuffer.length !== providedBuffer.length ||
    !timingSafeEqual(expectedBuffer, providedBuffer)
  ) {
    throw new Error('Invalid token.');
  }

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Invalid token.');
  }

  if (!isSignedTokenPayload(payload) || payload.exp <= Math.floor(Date.now() / 1000)) {
    throw new Error('Invalid or expired token.');
  }

  return payload;
}

export function getBearerToken(authorization: string | undefined): string {
  const match = authorization?.match(/^Bearer ([A-Za-z0-9._-]+)$/);
  if (!match) {
    throw new Error('A valid bearer token is required.');
  }
  return match[1];
}
