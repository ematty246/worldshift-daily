import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InactivityClueTimer } from './gameplay-timer.ts';

void describe('inactivity clue timer', () => {
  void it('starts at eight seconds and resets the deadline after accepted actions', () => {
    let nextHandle = 0;
    const scheduled: { readonly handle: number; readonly callback: () => void; readonly delay: number }[] = [];
    const cancelled: number[] = [];
    const timer = new InactivityClueTimer(
      (callback, delay) => {
        const handle = ++nextHandle;
        scheduled.push({ handle, callback, delay });
        return handle;
      },
      (handle) => cancelled.push(handle),
    );
    let shown = 0;
    timer.reset(() => shown += 1);
    const first = scheduled[0];
    if (!first) throw new Error('first deadline was not scheduled');
    assert.equal(first.delay, 8000);
    timer.reset(() => shown += 1);
    assert.deepEqual(cancelled, [first.handle]);
    first.callback();
    assert.equal(shown, 0);
    const current = scheduled[1];
    if (!current) throw new Error('reset deadline was not scheduled');
    current.callback();
    assert.equal(shown, 1);
    assert.equal(timer.pending, false);
    timer.reset(() => shown += 1);
    timer.stop();
    assert.equal(timer.pending, false);
  });
});
