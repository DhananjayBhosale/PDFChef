// qpdf (the WebAssembly build in node_modules/qpdf-run) for Node scripts: run it, or check a file.
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let context;
let printed = [];

const load = async () => {
  if (context) return context;
  const require = createRequire(import.meta.url);
  const file = path.join(root, 'node_modules/qpdf-run/vendor/qpdf/lib/qpdf.js');
  let ready;
  const done = new Promise((resolve) => { ready = resolve; });
  const ctx = {
    Module: {
      noInitialRun: true, onRuntimeInitialized: () => ready(),
      print: (line) => printed.push(line), printErr: (line) => printed.push(line),
      quit: (status, toThrow) => { throw toThrow ?? status; },
    },
    require, process, __dirname: path.dirname(file), __filename: file, console, URL, WebAssembly, TextDecoder, TextEncoder,
    setTimeout, clearTimeout, performance, crypto: globalThis.crypto, Buffer,
  };
  vm.createContext(ctx);
  vm.runInContext(await fs.readFile(file, 'utf8'), ctx, { filename: file });
  await done;
  context = ctx;
  return ctx;
};

const statusOf = (error) => (typeof error === 'number' ? error : error?.status);

/** Runs qpdf with `args` then input and output names; exit 0 or 3 (warnings) is success. */
export const qpdf = async (input, args) => {
  const { FS, callMain } = await load();
  FS.writeFile('/in.pdf', input);
  printed = [];
  try { callMain([...args, '/in.pdf', '/out.pdf']); } catch (error) {
    const status = statusOf(error);
    if (status !== 0 && status !== 3) context = null;
    if (status !== 0 && status !== 3) throw Object.assign(new Error(`qpdf exited ${status}: ${printed.slice(-3).join(' ')}`), { status });
  }
  const out = FS.readFile('/out.pdf');
  FS.unlink('/in.pdf'); FS.unlink('/out.pdf');
  return Buffer.from(out);
};

/** `qpdf --check`: ok for exit 0, or 3 (warnings only, listed). */
export const qpdfCheck = async (input, password) => {
  const { FS, callMain } = await load();
  FS.writeFile('/check.pdf', input);
  printed = [];
  let status = 0;
  try { callMain([...(password ? [`--password=${password}`] : []), '--check', '/check.pdf']); } catch (error) { status = statusOf(error) ?? 2; }
  try { FS.unlink('/check.pdf'); } catch { /* gone */ }
  // An Emscripten program that exited with an error is not safe to call again: start a new one.
  if (status !== 0 && status !== 3) context = null;
  const notes = printed.filter((line) => /WARNING|ERROR|error|damaged/i.test(line));
  return { ok: status === 0 || status === 3, status, warnings: status === 3 ? notes.slice(0, 3) : [], message: status === 0 || status === 3 ? '' : notes.slice(-2).join(' ').slice(0, 200) || `exit ${status}` };
};
