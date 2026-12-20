import assert from 'node:assert/strict';
import test from 'node:test';
import { ImageOpenError } from '../../services/imageIntake.ts';
import {
  ANDROID_IMAGE_DECODER_MAXIMUM_INPUT_BYTES,
  createAndroidImageDecoder,
  type AndroidImageDecoderNativePlugin,
} from '../../services/platform/android/androidImageDecoder.ts';

const CHUNK = 512 * 1024;
const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const fromBase64 = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));

/** A native side that records every call and returns `output` as the JPEG. */
const fakeNative = (output: Uint8Array, fail: { at?: 'convert' | 'read'; code?: string } = {}) => {
  const calls: string[] = [];
  const appended: number[] = [];
  let active = 0;
  let maxActive = 0;
  let received = new Uint8Array(0);
  const reject = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));
  const native: AndroidImageDecoderNativePlugin = {
    async begin({ byteLength }) {
      calls.push(`begin ${byteLength}`);
      active += 1;
      maxActive = Math.max(maxActive, active);
      received = new Uint8Array(0);
      await new Promise((resolve) => setTimeout(resolve, 1));
      return { sessionRef: 'session-1' };
    },
    async append({ sessionRef, data }) {
      assert.equal(sessionRef, 'session-1');
      const chunk = fromBase64(data);
      appended.push(chunk.length);
      received = new Uint8Array([...received, ...chunk]);
      return { receivedBytes: received.length };
    },
    async convert({ maxPixels }) {
      calls.push(`convert ${received.length} ${maxPixels}`);
      if (fail.at === 'convert') return reject(fail.code ?? 'IMAGE_UNREADABLE');
      return { byteLength: output.length, width: 10, height: 10 };
    },
    async read({ offset, length }) {
      calls.push(`read ${offset} ${length}`);
      if (fail.at === 'read') return reject(fail.code ?? 'IMAGE_INVALID_ARGUMENT');
      return { data: toBase64(output.subarray(offset, offset + length)) };
    },
    async end() {
      calls.push('end');
      active -= 1;
      return {};
    },
  };
  return { native, calls, appended, maxActive: () => maxActive, received: () => received };
};

const photo = (length: number) => new Blob([Uint8Array.from({ length }, (_, i) => i % 251)], { type: 'image/heic' });

test('the photo goes over in 512 KB chunks and the JPEG comes back whole', async () => {
  const jpeg = Uint8Array.from({ length: CHUNK + 1000 }, (_, i) => (i * 7) % 256);
  const fake = fakeNative(jpeg);
  const input = photo(2 * CHUNK + 300);
  const result = await createAndroidImageDecoder(fake.native)(input, 12_600_000);

  assert.equal(result.type, 'image/jpeg');
  assert.deepEqual(new Uint8Array(await result.arrayBuffer()), jpeg);
  assert.deepEqual(fake.appended, [CHUNK, CHUNK, 300]);
  assert.deepEqual(fake.received(), new Uint8Array(await input.arrayBuffer()));
  assert.deepEqual(fake.calls, [
    `begin ${2 * CHUNK + 300}`,
    `convert ${2 * CHUNK + 300} 12600000`,
    `read 0 ${CHUNK}`,
    `read ${CHUNK} 1000`,
    'end',
  ]);
});

test('a photo Android cannot fit in memory says "too large"; any other failure says "unreadable"', async () => {
  for (const [fail, problem] of [
    [{ at: 'convert', code: 'IMAGE_TOO_LARGE' }, 'too-large'],
    [{ at: 'convert', code: 'IMAGE_UNREADABLE' }, 'unreadable'],
    [{ at: 'read', code: 'IMAGE_INVALID_ARGUMENT' }, 'unreadable'],
  ] as const) {
    const fake = fakeNative(new Uint8Array(10), fail);
    await assert.rejects(
      createAndroidImageDecoder(fake.native)(photo(100), 7_000_000),
      (error) => error instanceof ImageOpenError && error.problem === problem,
    );
    assert.equal(fake.calls.at(-1), 'end', 'the native session is always closed');
  }
});

test('a broken native answer is unreadable, and oversized photos never reach the bridge', async () => {
  const fake = fakeNative(new Uint8Array(10));
  fake.native.convert = async () => ({ byteLength: 'many' });
  await assert.rejects(createAndroidImageDecoder(fake.native)(photo(100), 7_000_000),
    (error) => error instanceof ImageOpenError && error.problem === 'unreadable');

  const untouched = fakeNative(new Uint8Array(10));
  const huge = { size: ANDROID_IMAGE_DECODER_MAXIMUM_INPUT_BYTES + 1 } as Blob;
  await assert.rejects(createAndroidImageDecoder(untouched.native)(huge, 7_000_000),
    (error) => error instanceof ImageOpenError && error.problem === 'too-large');
  assert.deepEqual(untouched.calls, []);
});

test('photos added together are converted one at a time', async () => {
  const fake = fakeNative(new Uint8Array(20));
  const decode = createAndroidImageDecoder(fake.native);
  const results = await Promise.allSettled([decode(photo(10), 1000), decode(photo(20), 1000), decode(photo(30), 1000)]);
  assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'fulfilled', 'fulfilled']);
  assert.equal(fake.maxActive(), 1);
});
