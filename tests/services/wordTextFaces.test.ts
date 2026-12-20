import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { splitWordRuns, uncoveredCharacters, type WordFace } from '../../services/wordTextFaces.ts';

const subset = (name: string) => readFileSync(new URL(`../../node_modules/@fontsource/noto-sans/files/noto-sans-${name}-400-normal.woff`, import.meta.url));

// Review N-21 part 2: Word to PDF refused Polish, Turkish and Russian text, which are app languages.
test('Word to PDF draws Polish, Turkish and Russian with the Noto subsets and keeps the text', async () => {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const faces: WordFace[] = [];
  for (const name of ['latin', 'latin-ext', 'cyrillic']) {
    const bytes = subset(name);
    const coverage = fontkit.create(new Uint8Array(bytes)) as unknown as { hasGlyphForCodePoint(codePoint: number): boolean };
    faces.push({ font: await pdf.embedFont(bytes, { subset: true }), has: (codePoint) => coverage.hasGlyphForCodePoint(codePoint) });
  }
  const line = 'Zażółć gęślą jaźń, İstanbul ğüşıöç, Привет мир';
  assert.deepEqual(uncoveredCharacters([line], (codePoint) => faces.some((face) => face.has(codePoint))), []);
  assert.deepEqual(uncoveredCharacters([line], (codePoint) => faces[0].has(codePoint)).slice(0, 2), ['ż', 'ł']);
  const runs = splitWordRuns(line, faces);
  assert.equal(runs.map((run) => run.text).join(''), line);
  for (const run of runs) {
    for (const character of Array.from(run.text)) {
      if (!/\s/u.test(character)) assert.ok(run.face.has(character.codePointAt(0)!), `${character} is drawn with a face that has it`);
    }
  }
  const page = pdf.addPage([600, 100]);
  let x = 10;
  for (const run of runs) {
    page.drawText(run.text, { x, y: 50, size: 11, font: run.face.font });
    x += run.face.font.widthOfTextAtSize(run.text, 11);
  }
  const task = pdfjs.getDocument({ data: await pdf.save(), verbosity: 0 });
  const doc = await task.promise;
  const text = (await (await doc.getPage(1)).getTextContent()).items.map((item) => ('str' in item ? item.str : '')).join('');
  await task.destroy();
  assert.equal(text.replace(/\s+/g, ' ').trim(), line);
});

// Review N-21: text boxes were printed twice, from mc:Choice and from mc:Fallback.
test('Word to PDF skips the mc:Fallback copy of a text box', () => {
  const source = readFileSync(new URL('../../services/officeDocument.ts', import.meta.url), 'utf8');
  assert.match(source, /element\.namespaceURI === MARKUP_COMPATIBILITY_NAMESPACE && element\.localName === 'Fallback'\) return;/);
  assert.match(source, /'http:\/\/schemas\.openxmlformats\.org\/markup-compatibility\/2006'/);
});
