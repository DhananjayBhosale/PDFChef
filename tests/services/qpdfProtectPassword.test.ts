import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { protectArgs } from '../../services/qpdfArgs.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const libDir = resolve(root, 'node_modules/qpdf-run/vendor/qpdf/lib');

type Qpdf = { callMain(args: string[]): number; FS: { writeFile(name: string, data: Uint8Array): void; readFile(name: string): Uint8Array; analyzePath(name: string): { exists: boolean }; unlink(name: string): void } };

/** The same qpdf WebAssembly build the app runs, loaded in Node. */
const loadQpdf = () => new Promise<{ qpdf: Qpdf; stderr: string[] }>((done) => {
  const stderr: string[] = [];
  const scope = globalThis as Record<string, unknown>;
  const module: Record<string, unknown> = {
    noInitialRun: true,
    locateFile: (file: string) => resolve(libDir, file),
    print: (line: string) => stderr.push(line),
    printErr: (line: string) => stderr.push(line),
    onRuntimeInitialized: () => done({
      qpdf: { callMain: (args) => (scope.callMain as Qpdf['callMain'])(args), FS: scope.FS as Qpdf['FS'] },
      stderr,
    }),
  };
  scope.Module = module;
  scope.require = createRequire(import.meta.url);
  scope.__dirname = libDir;
  (0, eval)(readFileSync(resolve(libDir, 'qpdf.js'), 'utf8'));
});

const opens = async (bytes: Uint8Array, password: string) => {
  const task = pdfjs.getDocument({ data: bytes.slice(), password, verbosity: 0 });
  try {
    return (await task.promise).numPages;
  } finally {
    await task.destroy();
  }
};

// Review C-2: AES-128 took "पासवर्ड12" with only a warning and wrote a file PDF.js then refused with the
// right password. Review C-22: a password starting with "-" or "@" stopped qpdf, and the screen called
// the PDF damaged.
test('Protect PDF writes a file that opens with Hindi, Russian, "-" and "@" passwords', async () => {
  const { qpdf, stderr } = await loadQpdf();
  const sample = readFileSync(resolve(root, 'qa-sample.pdf'));
  for (const password of ['पासवर्ड12', 'Пароль123', '-abc1234', '--Secret12', '@Secret123', 'plain-pass']) {
    stderr.length = 0;
    for (const name of ['input.pdf', 'output.pdf']) if (qpdf.FS.analyzePath(name).exists) qpdf.FS.unlink(name);
    qpdf.FS.writeFile('input.pdf', new Uint8Array(sample));
    const code = qpdf.callMain(protectArgs(password));
    assert.equal(code, 0, `${password}: qpdf exit ${code} ${stderr.join(' ')}`);
    assert.deepEqual(stderr.filter(line => /password/i.test(line)), [], password);
    const output = qpdf.FS.readFile('output.pdf');
    assert.ok(await opens(output, password) > 0, `${password} opens the file`);
    await assert.rejects(opens(output, `${password}x`), /password/i, `${password}: a wrong password is refused`);
  }
});
