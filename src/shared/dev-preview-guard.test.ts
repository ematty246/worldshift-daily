import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Regression guard for Phase 2.1: the developer preview must only be reachable
 * through the compile-time flag, never through hidden runtime gestures.
 */
const CLIENT = join(import.meta.dirname, '..', 'client');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

void describe('developer preview guard', () => {
  const files = sources(CLIENT).map((path) => ({ path, text: readFileSync(path, 'utf8') }));

  void it('never imports the dev panel statically', () => {
    for (const { path, text } of files) {
      assert.ok(!/import\s+[^;]*from\s+['"]\.\/ui\/DevPanel['"]/.test(text), `${path} statically imports DevPanel`);
      assert.ok(!/from\s+['"]\.\/DevPanel['"]/.test(text), `${path} statically imports DevPanel`);
    }
  });

  void it('loads the dev panel only behind the compile-time flag', () => {
    const game = files.find((file) => file.path.endsWith('game.ts'));
    assert.ok(game, 'game.ts not found');
    assert.match(game.text, /const DEV_PREVIEW = __WORLDSHIFT_DEV_PREVIEW__;/);
    const gate = game.text.indexOf('if (DEV_PREVIEW) {');
    const load = game.text.indexOf("import('./ui/DevPanel')");
    assert.ok(gate > 0 && load > gate, 'DevPanel must be imported inside the DEV_PREVIEW branch');
  });

  void it('has no hidden key sequence or long-press toggles', () => {
    for (const { path, text } of files) {
      assert.ok(!text.includes('wsdev'), `${path} contains the old key sequence`);
      assert.ok(!/setTimeout\([^)]*onToggleDev/.test(text), `${path} contains a timed (long-press) dev toggle`);
    }
  });
});
