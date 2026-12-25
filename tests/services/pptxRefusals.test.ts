import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { registerHooks } from 'node:module';
import { LocalizedError } from '../../services/i18n/errors.ts';

// The converter names its fonts by address, as the bundler gives them; Node needs no more than that.
registerHooks({
  resolve: (specifier, context, next) => {
    try { return next(specifier, context); } catch (error) {
      if (!specifier.startsWith('.')) throw error;
      return next(`${specifier}.ts`, context);
    }
  },
  load: (url, context, next) => (/\.(woff2?|ttf|mjs\?url)$|\?url$/.test(url)
    ? { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` }
    : next(url, context)),
});
const { convertPptxToPdf } = await import('../../services/officeDocument.ts');

// Finding 31 (code audit, 25 Dec 2026): every failure to read a presentation was wrapped in a plain
// English error, so the screen showed it untranslated and could not tell what kind it was.
const key = async (file: File) => {
  try {
    await convertPptxToPdf(file, 'keep');
  } catch (error) {
    return error instanceof LocalizedError ? error.translationKey : `not a known error: ${error}`;
  }
  return 'converted';
};

test('a file that is not a presentation fails with a translated reason', async () => {
  assert.equal(await key(new File(['PK\u0003\u0004 broken'], 'a.pptx')), 'office-document.choose.a.pptx.powerpoint.file.4f366c');
});

test('a presentation past the reader\'s limits is called too large, not a wrong file', async () => {
  const zip = new JSZip();
  for (let index = 0; index < 5000; index += 1) zip.file(`ppt/part${index}.xml`, '');
  assert.equal(await key(new File([await zip.generateAsync({ type: 'uint8array' })], 'a.pptx')), 'office-document.this.presentation.is.too.large.to.convert.8fae01');
});
