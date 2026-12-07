import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { requiresPlayerSession } from './account-routes.ts';

void describe('player session request routing', () => {
  void it('attaches the session grant to the exact clue API root and its routes', () => {
    assert.equal(requiresPlayerSession('/api/clue'), true);
    assert.equal(requiresPlayerSession('/api/clue/'), true);
    assert.equal(requiresPlayerSession('/api/clue?mode=daily'), true);
    assert.equal(requiresPlayerSession('/api/clues'), false);
    assert.equal(requiresPlayerSession('/api/daily'), false);
  });
});
