import { signToken } from './security';

export function getBackendBaseUrl(): string {
  const configuredUrl = process.env.PXXL_API_URL || process.env.NEXT_PUBLIC_BACKEND_URL;
  if (!configuredUrl) {
    throw new Error('PXXL_API_URL or NEXT_PUBLIC_BACKEND_URL must point to the Pxxl service.');
  }

  const url = new URL(configuredUrl);
  if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') {
    throw new Error('The Pxxl backend URL must use HTTPS in production.');
  }
  return url.toString().replace(/\/+$/, '');
}

export function createBackendAuthorization(): string {
  return `Bearer ${signToken({ scope: 'web' }, 10 * 60)}`;
}

export function createBackendHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  headers.set('Authorization', createBackendAuthorization());
  const webOrigin = process.env.WEB_ORIGIN;
  if (webOrigin) headers.set('Origin', webOrigin);
  return headers;
}
