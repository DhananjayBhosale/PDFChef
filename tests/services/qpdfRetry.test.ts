import assert from 'node:assert/strict';
import test from 'node:test';
import { qpdfStoppedOnFile } from '../../services/qpdfRetry.ts';

const qpdfError = (code: string, message = '352872') => Object.assign(new Error(message), { name: 'QpdfRunError', code });

test('only qpdf stopping on the file is retried on a clean copy', () => {
  assert.equal(qpdfStoppedOnFile(qpdfError('QPDF_EXEC_FAILED')), true);
  for (const code of ['QPDF_TIMEOUT', 'QPDF_INIT_FAILED', 'QPDF_INVALID_INPUT', 'QPDF_OUTPUT_MISSING']) {
    assert.equal(qpdfStoppedOnFile(qpdfError(code)), false, code);
  }
  for (const other of [new Error('qpdf exited with status 2'), null, undefined, 352872, 'QPDF_EXEC_FAILED']) {
    assert.equal(qpdfStoppedOnFile(other), false, String(other));
  }
});
