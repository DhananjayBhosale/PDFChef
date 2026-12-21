import assert from 'node:assert/strict';
import test from 'node:test';
import { ocrPagesToMarkdown, textToMarkdown } from '../../services/ocrMarkdown.ts';

// Review, Jul 2026: "a feature which converts Scanned Image PDF into .Md file directly".
test('paragraphs are joined, broken words rejoined, lists kept and formatting characters escaped', () => {
  const text = [
    'Notice for all resi-',
    'dents of the society',
    '',
    '• Water supply stops at 10 am',
    '- Meeting in hall',
    '1) Bring ID',
    '2. Pay dues',
    '',
    '# not a heading *really*',
    'पाणीपुरवठा १० वाजता बंद राहील',
  ].join('\n');
  assert.equal(textToMarkdown(text), [
    'Notice for all residents of the society',
    '',
    '- Water supply stops at 10 am',
    '- Meeting in hall',
    '1. Bring ID',
    '2. Pay dues',
    '',
    '\\# not a heading \\*really\\* पाणीपुरवठा १० वाजता बंद राहील',
  ].join('\n'));
});

test('each page with words gets its own heading; a one-page file needs none', () => {
  assert.equal(ocrPagesToMarkdown([{ pageNumber: 1, text: 'Hello' }]), 'Hello\n');
  assert.equal(
    ocrPagesToMarkdown([{ pageNumber: 1, text: 'First' }, { pageNumber: 2, text: '' }, { pageNumber: 3, text: 'Third' }]),
    '## Page 1\n\nFirst\n\n## Page 3\n\nThird\n',
  );
});
