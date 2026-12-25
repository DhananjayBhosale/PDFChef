import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const reader = readFileSync(new URL('../../components/Tools/ViewPDF.tsx', import.meta.url), 'utf8');

// A long file has a thousand page components. The reader re-renders for every page scrolled past,
// letter typed in Find and progress line, so the pages must not re-render with it.
test('the reader draws its pages behind one memo boundary', () => {
  assert.match(reader, /const ViewerPages = React\.memo\(function ViewerPages\(/);
  assert.match(reader, /<ViewerPages pdfDoc=\{pdfDoc\} zoom=\{zoom\} onActivePage=\{handleActivePage\} gutter=\{gutter\} \/>/);
  // The boundary holds only while every prop keeps its identity between renders.
  assert.match(reader, /const handleActivePage = useCallback\(/);
});

test('Find reports its progress by time, not once for every page', () => {
  assert.match(reader, /if \(performance\.now\(\) - shownAt >= 100\) \{\s*shownAt = performance\.now\(\);\s*setStatus\(/);
});
