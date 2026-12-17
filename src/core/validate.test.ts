import assert from 'node:assert/strict';
import test from 'node:test';
import { qualitySchema } from './validate';

test('quality validation accepts discovered resolutions and rejects injected format selectors', () => {
  assert.equal(qualitySchema.safeParse('4320p').success, true);
  assert.equal(qualitySchema.safeParse('bestvideo[height<=720]').success, false);
});
