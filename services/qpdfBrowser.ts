import { createQpdfRunner } from 'qpdf-run';
import { LocalizedError } from './i18n/errors.ts';
import { qpdfRanOutOfMemory } from './qpdfRetry';
import { protectArgs } from './qpdfArgs';
import qpdfWorkerUrl from 'qpdf-run/worker?url';
import qpdfJsUrl from 'qpdf-run/qpdf.js?url';
import qpdfWasmUrl from 'qpdf-run/qpdf.wasm?url';

const runQpdf = async (input: Uint8Array, args: string[], failOnWarning?: RegExp) => {
  const runner = await createQpdfRunner({
    workerUrl: qpdfWorkerUrl,
    qpdfJsUrl,
    wasmUrl: qpdfWasmUrl,
    timeoutMs: 120_000,
  });
  try {
    const result = await runner.run({
      inputs: { 'input.pdf': input },
      args,
      outputs: ['output.pdf'],
    });
    // qpdf exits 3 ("done, with warnings") and still writes the file. A warning about the password
    // means other readers may not open it, so that file is not handed out (review C-2).
    const warning = failOnWarning && [...result.warnings, ...result.stderr].find(line => failOnWarning.test(line));
    if (warning) throw new Error(warning);
    return result.outputs['output.pdf'];
  } catch (error) {
    if (!qpdfRanOutOfMemory(error)) throw error;
    const tooLarge = new LocalizedError('error.pdfTooLargeForQpdf');
    tooLarge.cause = error;
    throw tooLarge;
  } finally {
    await runner.destroy();
  }
};

export const encryptPdfWithAes256 = (input: Uint8Array, password: string) => runQpdf(input, protectArgs(password), /password/i);

// With no password, qpdf opens the file with the empty one, which is how an owner-only file opens.
export const decryptPdf = (input: Uint8Array, password: string) => runQpdf(input, [
  ...(password ? [`--password=${password}`] : []),
  '--decrypt',
  '--',
  'input.pdf',
  'output.pdf',
]);
