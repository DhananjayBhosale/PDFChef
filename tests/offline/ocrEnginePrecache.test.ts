import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { relaxedSimd, simd } from 'wasm-feature-detect';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const core = (kind: string) => `/vendor/tesseract/core/tesseract-core-${kind}lstm.wasm.js`;
const engines = [core(''), core('relaxedsimd-'), core('simd-')];
const others = ['/assets/index-own.js', '/vendor/tesseract/lang/eng.traineddata', '/vendor/tesseract/worker.min.js'];
const source = read('public/sw.js').replace('/*__PDF_CHEF_PRECACHE__*/ []', JSON.stringify([...others, ...engines]));

/** Installs the worker in a browser that can run `features`, and returns what it cached and asked. */
const install = async (features?: string[]) => {
  let cached: string[] = [];
  const asked: string[] = [];
  const listeners: Record<string, (event: { waitUntil(work: Promise<unknown>): void }) => void> = {};
  runInNewContext(source, {
    self: { location: { origin: 'https://pdfchef.dhananjaytech.app' }, addEventListener: (name: string, fn: never) => { listeners[name] = fn; } },
    caches: { open: async () => ({ addAll: async (paths: string[]) => { cached = [...paths]; } }) },
    WebAssembly: features && { validate: (bytes: Uint8Array) => { asked.push([...bytes].join()); return features.includes([...bytes].join()); } },
  });
  let work: Promise<unknown> = Promise.resolve();
  listeners.install({ waitUntil: (promise) => { work = promise; } });
  await work;
  return { cached, asked };
};

/** The engine the installed tesseract.js loads in a browser with these two answers. */
const picked = async (hasSimd: boolean, hasRelaxedSimd: boolean) => {
  let file = '';
  const context: Record<string, unknown> = {
    module: { exports: undefined },
    require: (name: string) => (name === 'wasm-feature-detect'
      ? { simd: async () => hasSimd, relaxedSimd: async () => hasRelaxedSimd }
      : { dependencies: { 'tesseract.js-core': '^0.0.0' } }),
  };
  context.global = { importScripts: (path: string) => { file = path; (context.global as Record<string, unknown>).TesseractCore = {}; } };
  runInNewContext(read('node_modules/tesseract.js/src/worker-script/browser/getCore.js'), context);
  await (context.module as { exports: (...args: unknown[]) => Promise<unknown> }).exports(true, '/vendor/tesseract/core', { progress() {} });
  return file;
};

/** The bytes the installed wasm-feature-detect, which tesseract.js picks its engine with, checks. */
const checkedBy = async (detect: () => Promise<boolean>) => {
  const { validate } = WebAssembly;
  let bytes = '';
  WebAssembly.validate = (source) => { bytes = [...new Uint8Array(source as Uint8Array)].join(); return true; };
  try { await detect(); } finally { WebAssembly.validate = validate; }
  return bytes;
};

test('the offline cache takes the one OCR engine that tesseract.js will ask for', async () => {
  const [plain, relaxed] = [await checkedBy(simd), await checkedBy(relaxedSimd)];
  assert.ok(plain && relaxed && plain !== relaxed);
  for (const [features, engine] of [[[], core('')], [[plain], core('simd-')], [[plain, relaxed], core('relaxedsimd-')]] as Array<[string[], string]>) {
    const { cached, asked } = await install(features);
    assert.deepEqual(cached.filter((path) => engines.includes(path)), [engine]);
    for (const path of others) assert.ok(cached.includes(path), path);
    assert.equal(asked[0], relaxed);
    assert.equal(await picked(features.includes(plain), features.includes(relaxed)), engine);
  }
});

test('a browser without WebAssembly still gets its offline copy', async () => {
  const { cached } = await install();
  for (const path of others) assert.ok(cached.includes(path), path);
});

test('no separate OCR .wasm is built in: each engine file holds its own', () => {
  const built = readdirSync(new URL('../../dist/vendor/tesseract/core', import.meta.url));
  assert.deepEqual(built.sort(), engines.map((path) => path.split('/').pop()).sort());
});
