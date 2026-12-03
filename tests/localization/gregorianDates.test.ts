import assert from 'node:assert/strict';
import test from 'node:test';
import { dateFormat, formatDate, getLocale, setLocalePreference } from '../../services/i18n/core.ts';
import { shortDayMonth } from '../../components/UI/format.ts';

// On iPhones, Arabic (Saudi Arabia) defaults to the Hijri calendar, where 4 Dec 2026 falls in 1448.
// Node's own data defaults it to Gregorian, so the tests below also name the Hijri calendar in the
// locale tag, as the phone does. Every date in the app is Gregorian, in the language's own digits
// (owner, 2 Dec 2026).
const day = new Date(2026, 11, 4);
const arabicDigits = (value: number) => new Intl.NumberFormat('ar-SA').format(value).replace(/[٬,]/g, '');

test('dates are Gregorian in Arabic, with Arabic digits', async () => {
  const before = getLocale();
  await setLocalePreference('ar-SA', false);
  try {
    const text = formatDate(day, { day: 'numeric', month: 'short', year: 'numeric' });
    assert.ok(text.includes(arabicDigits(2026)), `expected the year ٢٠٢٦ in "${text}"`);
    assert.ok(!text.includes(arabicDigits(1448)), `no Hijri year in "${text}"`);
    assert.ok(text.includes(arabicDigits(4)), `expected the day ٤ in "${text}"`);
    const parts = new Intl.DateTimeFormat('ar-SA', { calendar: 'gregory', month: 'long' }).format(day);
    assert.ok(formatDate(day, { month: 'long' }).includes(parts));
  } finally {
    await setLocalePreference(before, false);
  }
});

test('the Gregorian calendar wins over a language whose own default is another calendar', () => {
  assert.equal(dateFormat('ar-SA-u-ca-islamic-umalqura', { year: 'numeric' }).format(day), arabicDigits(2026));
  assert.equal(dateFormat('th-TH', { year: 'numeric' }).format(day), '2026');
  assert.equal(dateFormat('ar-SA').resolvedOptions().calendar, 'gregory');
});

test('the short day and month in file names is Gregorian in Arabic', () => {
  const text = shortDayMonth(day, 'ar-SA');
  assert.ok(text.startsWith(arabicDigits(4)), `expected the Gregorian day ٤ in "${text}"`);
  assert.equal(text, new Intl.DateTimeFormat('ar-SA', { calendar: 'gregory', day: 'numeric', month: 'short' }).format(day).replace(/\./g, '').replace(/\s+/g, ' ').trim());
  assert.equal(shortDayMonth(day, 'en-US'), '4 Dec');
  assert.equal(shortDayMonth(day, 'ar-SA-u-ca-islamic-umalqura'), text, 'a Hijri default never reaches a file name');
});
