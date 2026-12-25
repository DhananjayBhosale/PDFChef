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

// Audit, 25 Dec 2026, finding 23: "J. Kumar signed" came out as "J\\) Kumar signed".
test('a name or an abbreviation that starts a line is left as it was read', () => {
  assert.equal(textToMarkdown('J. Kumar signed'), 'J. Kumar signed');
  assert.equal(textToMarkdown('This agreement was signed by\nJ. Kumar in Pune'), 'This agreement was signed by J. Kumar in Pune');
  assert.equal(textToMarkdown('c. 1900 the mill closed'), 'c. 1900 the mill closed');
  assert.equal(textToMarkdown('- Water supply stops\n\nV. Rao, Secretary'), '- Water supply stops\n\nV. Rao, Secretary');
});

test('lettered and roman lists keep one item a line and their own mark', () => {
  assert.equal(textToMarkdown('Rules\na. No parking\nb. No pets'), 'Rules\n\na. No parking\nb. No pets');
  assert.equal(textToMarkdown('i. Scope\nii. Term\niii. Fees'), 'i. Scope\nii. Term\niii. Fees');
  assert.equal(textToMarkdown('A. Scope covers the\nwhole site\nB. Term'), 'A. Scope covers the\n\nwhole site\n\nB. Term');
  assert.equal(textToMarkdown('a) Bring ID\nb) Pay dues'), 'a\\) Bring ID\nb\\) Pay dues');
});

test('each page with words gets its own heading; a one-page file needs none', () => {
  assert.equal(ocrPagesToMarkdown([{ pageNumber: 1, text: 'Hello' }]), 'Hello\n');
  assert.equal(
    ocrPagesToMarkdown([{ pageNumber: 1, text: 'First' }, { pageNumber: 2, text: '' }, { pageNumber: 3, text: 'Third' }]),
    '## Page 1\n\nFirst\n\n## Page 3\n\nThird\n',
  );
});
