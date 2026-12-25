import assert from 'node:assert/strict';
import test from 'node:test';
import { createAndroidHaptics } from '../../services/platform/android/androidHaptics.ts';

test('Android ticks when a held item lifts, and for nothing else', async () => {
  let ticks = 0;
  const haptics = createAndroidHaptics({ lift: async () => { ticks += 1; } });
  for (const signal of ['selection', 'commit', 'warning', 'error'] as const) await haptics.signal(signal);
  assert.equal(ticks, 0);
  await haptics.signal('lift');
  assert.equal(ticks, 1);
});

test('a phone that cannot tick reports it, and the screen ignores it', async () => {
  const haptics = createAndroidHaptics({ lift: () => Promise.reject(new Error('not implemented')) });
  await assert.rejects(haptics.signal('lift'), /not implemented/);
});
