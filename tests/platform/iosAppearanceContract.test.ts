import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// The native iOS reader and its Open-In cover follow the app's Appearance setting by reading
// the web app's saved choice. Renaming the key or its values would silently break that.
test('the iOS native reader reads the web app appearance key and values', () => {
  const appearance = readFileSync('hooks/useAppearance.tsx', 'utf8');
  const native = readFileSync('ios/App/App/PdfChefOpenInCover.swift', 'utf8');
  assert.match(appearance, /const THEME_KEY = 'theme';/);
  assert.match(native, /localStorage\.getItem\('theme'\)/);
  for (const value of ['light', 'dark', 'system']) {
    assert.match(appearance, new RegExp(`'${value}'`));
    assert.match(native, new RegExp(`"${value}"`));
  }
});
