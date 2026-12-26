import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { withoutOutputPayload, type OutputRecord } from '../../services/workspace.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const workspace = readFileSync(resolve(root, 'services/workspace.ts'), 'utf8');

const record = (): OutputRecord => ({
  id: 'session-1',
  filename: 'Scan.pdf',
  mimeType: 'application/pdf',
  size: 23,
  toolPath: '/make-pdf',
  createdAt: 42,
  blob: new Blob(['%PDF-1.7\n%%EOF'], { type: 'application/pdf' }),
});

test('payload-only clear removes bytes while preserving every session record field', () => {
  const original = record();
  const cleared = withoutOutputPayload(original);
  assert.deepEqual(cleared, { ...original, blob: null });
  assert.equal(original.blob instanceof Blob, true);
  assert.equal(withoutOutputPayload(cleared), cleared);
});

test('session payload clearing is one read-write cursor transaction', () => {
  const body = workspace.slice(
    workspace.indexOf('export const clearOutputDocuments'),
    workspace.indexOf('export const recordOutput'),
  );
  assert.match(body, /db\.transaction\(OUTPUT_STORE, 'readwrite'\)/);
  assert.match(body, /store\.openCursor\(\)/);
  assert.match(body, /cursor\.update\(withoutOutputPayload\(record\)\)/);
  assert.match(body, /await transactionComplete\(transaction\)/);
  assert.doesNotMatch(body, /\.clear\(\)/);
});
