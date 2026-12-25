import assert from 'node:assert/strict';
import test from 'node:test';
import { bytesToBase64, canonicalBase64ToBytes } from '../../services/platform/base64.ts';

// The rule the Android bridge applied before: canonical alphabet and padding, and the bytes must
// encode back to the same string.
const reference = (value: string): number[] | null => {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  return bytes.toString('base64') === value ? [...bytes] : null;
};
const decode = (value: string) => {
  const bytes = canonicalBase64ToBytes(value);
  return bytes && [...bytes];
};

test('every byte value and every tail length round trips through one string', () => {
  for (let length = 0; length <= 260; length += 1) {
    const bytes = Uint8Array.from({ length }, (_, index) => (index * 7 + length) & 0xff);
    const encoded = bytesToBase64(bytes);
    assert.equal(encoded, Buffer.from(bytes).toString('base64'));
    assert.deepEqual(decode(encoded), [...bytes]);
  }
  const chunk = Uint8Array.from({ length: 512 * 1024 }, (_, index) => (index * 31) & 0xff);
  assert.equal(bytesToBase64(chunk), Buffer.from(chunk).toString('base64'));
  assert.equal(Buffer.compare(Buffer.from(canonicalBase64ToBytes(bytesToBase64(chunk))!), Buffer.from(chunk)), 0);
});

test('only canonical base64 is decoded', () => {
  // Every string of up to five characters over a small alphabet of the awkward cases.
  const alphabet = ['A', 'B', 'E', 'Q', '/', '+', '=', ' ', '\n', '-', '_', 'é'];
  let values = [''];
  for (let length = 0; length <= 5; length += 1) {
    for (const value of values) assert.deepEqual(decode(value), reference(value), JSON.stringify(value));
    if (length < 5) values = values.flatMap(value => alphabet.map(character => value + character));
  }
  for (const value of ['AAAAAA==AAAA', 'AAAA    ', 'AAAAAB==', 'AAAAAAB=', 'AAAA\n\n\n\n', 'AA  AA==', 'AAAAAAA ', 'AAAA A==']) {
    assert.deepEqual(decode(value), reference(value), JSON.stringify(value));
  }
});

test('a slower conversion that PDF.js adds later is not used', async (context) => {
  const own = [Uint8Array, Uint8Array.prototype].map((target, index) => {
    const key = index ? 'toBase64' : 'fromBase64';
    const saved = Object.getOwnPropertyDescriptor(target, key);
    delete (target as unknown as Record<string, unknown>)[key];
    return () => (saved ? Object.defineProperty(target, key, saved) : delete (target as unknown as Record<string, unknown>)[key]);
  });
  context.after(() => own.forEach(restore => restore()));
  const fresh = await import(`../../services/platform/base64.ts?${'without'}`) as typeof import('../../services/platform/base64.ts');
  const late = () => { throw new Error('the late one was used'); };
  Object.assign(Uint8Array, { fromBase64: late });
  Object.assign(Uint8Array.prototype, { toBase64: late });
  assert.equal(fresh.bytesToBase64(Uint8Array.of(1, 2, 3, 4)), 'AQIDBA==');
  assert.deepEqual([...fresh.canonicalBase64ToBytes('AQIDBA==')!], [1, 2, 3, 4]);
  assert.equal(fresh.canonicalBase64ToBytes('AQIDBB=='), null);
});
