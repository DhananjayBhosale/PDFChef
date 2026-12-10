import assert from 'node:assert/strict';
import test from 'node:test';
import { isSRGBProfile } from '../../services/iccProfile.ts';
import { DISPLAY_P3, SRGB, curv, gamma, profile } from './iccProfileFixtures.ts';

// parametricCurveType function 3 with the sRGB constants, as s15Fixed16 numbers.
const srgbPara = [0x70617261, 0, 3 << 16, ...[2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045]
  .map(value => Math.round(value * 65536) >>> 0)];

test('an embedded sRGB profile counts as sRGB', () => {
  assert.equal(isSRGBProfile(profile(SRGB, gamma(2.2))), true);
  assert.equal(isSRGBProfile(profile(SRGB, srgbPara)), true);
});

test('wider gamuts, other tone curves and non-RGB profiles keep their pictures untouched', () => {
  assert.equal(isSRGBProfile(profile(DISPLAY_P3, gamma(2.2))), false);
  assert.equal(isSRGBProfile(profile(SRGB, gamma(1.8))), false);
  assert.equal(isSRGBProfile(profile(SRGB, curv(0))), false);
  assert.equal(isSRGBProfile(profile(SRGB, gamma(2.2), 'GRAY')), false);
});

test('a truncated or empty profile is not trusted', () => {
  assert.equal(isSRGBProfile(profile(SRGB, gamma(2.2)).subarray(0, 180)), false);
  assert.equal(isSRGBProfile(new Uint8Array(0)), false);
});
