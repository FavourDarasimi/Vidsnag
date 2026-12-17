import assert from 'node:assert/strict';
import test from 'node:test';
import { signToken, verifyToken } from './security';

test('signed web tokens verify and retain their scope', () => {
  process.env.BACKEND_AUTH_SECRET = 'test-secret-with-at-least-32-bytes';
  const token = signToken({ scope: 'web' }, 60);

  assert.equal(verifyToken(token).scope, 'web');
});

test('tampered signed tokens are rejected', () => {
  process.env.BACKEND_AUTH_SECRET = 'test-secret-with-at-least-32-bytes';
  const token = signToken({ scope: 'file', fileId: 'download-123' }, 60);
  const tampered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`;

  assert.throws(() => verifyToken(tampered), /Invalid token/);
});

test('file tokens retain the file identifier in signed claims', () => {
  process.env.BACKEND_AUTH_SECRET = 'test-secret-with-at-least-32-bytes';
  const token = signToken({ scope: 'file', fileId: 'download-123' }, 60);

  assert.deepEqual(
    { scope: verifyToken(token).scope, fileId: verifyToken(token).fileId },
    { scope: 'file', fileId: 'download-123' }
  );
});
