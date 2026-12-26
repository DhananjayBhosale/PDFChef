import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = async (relative: string): Promise<string> =>
  readFile(new URL(`../../${relative}`, import.meta.url), 'utf8');

// The gate itself is tested in tests/platform; this is its wiring, and nothing runs index.tsx.
test('an Android upgrade does not show onboarding again: the app draws once, after the check', async () => {
  const entry = await source('index.tsx');
  const from = entry.indexOf("} else if (shellTarget === 'android') {");
  const branch = entry.slice(from, entry.indexOf('} else {', from));
  const construct = branch.indexOf('const androidPlatform = createAndroidWorkspacePlatform(browserPlatform);');
  const start = branch.indexOf('startAndroidOnboardingContinuity(settleWithin, () => render(androidPlatform))');
  assert.ok(construct >= 0 && start > construct);
  assert.equal((branch.match(/render\(/g) ?? []).length, 1);
});

test('T911: continuity module has no logging or legacy mutation surface', async () => {
  const continuity = await source('services/platform/android/androidOnboardingContinuity.ts');
  assert.doesNotMatch(continuity, /console\.|setThemeMode|AndroidLegacySettingsWriter|writeLegacy|onboarding_completed\s*:/);
  assert.match(continuity, /snapshot\.values\.onboarding_completed === true/);
  assert.match(continuity, /if \(!ports\.isCommitAllowed\(\)\) return 'abandoned'/);
});
