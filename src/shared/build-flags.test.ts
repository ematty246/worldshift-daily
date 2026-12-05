import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEV_PREVIEW_MODE, resolveDevPreview } from './build-flags.ts';

void describe('developer preview build flag', () => {
  void it('is disabled for a default production build', () => {
    assert.equal(resolveDevPreview('production', undefined), false);
    assert.equal(resolveDevPreview('production', ''), false);
    assert.equal(resolveDevPreview('production', '0'), false);
    assert.equal(resolveDevPreview('development', undefined), false);
  });

  void it('is enabled only by the explicit mode or environment variable', () => {
    assert.equal(resolveDevPreview(DEV_PREVIEW_MODE, undefined), true);
    assert.equal(resolveDevPreview('production', '1'), true);
    assert.equal(resolveDevPreview('production', 'TRUE'), true);
    assert.equal(resolveDevPreview('production', 'yes'), false);
  });
});
