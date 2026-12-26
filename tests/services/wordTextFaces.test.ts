import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWordMeasurer, splitWordRuns, uncoveredCharacters, writeByWord, type WordFace } from '../../services/wordTextFaces.ts';

const subset = (name: string) => readFileSync(new URL(`../../node_modules/@fontsource/noto-sans/files/noto-sans-${name}-400-normal.woff`, import.meta.url));

const facesOf = async (pdf: PDFDocument, names: string[]) => {
  const faces: WordFace[] = [];
  for (const name of names) {
    const bytes = subset(name);
    const coverage = fontkit.create(new Uint8Array(bytes)) as unknown as { hasGlyphForCodePoint(codePoint: number): boolean };
    faces.push({ font: await pdf.embedFont(bytes, { subset: true }), has: (codePoint) => coverage.hasGlyphForCodePoint(codePoint) });
  }
  return faces;
};

// Review N-21 part 2: Word to PDF refused Polish, Turkish and Russian text, which are app languages.
test('Word to PDF draws Polish, Turkish and Russian with the Noto subsets and keeps the text', async () => {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const faces = await facesOf(pdf, ['latin', 'latin-ext', 'cyrillic']);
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

const letters = Array.from('AVTWLYPFfijltvwyo019.,;:!?-–—()"\'/&%€ąęłőşğİżЖДРуттцΑΔλώςếộặ');
const lines = letters.map((left) => letters.map((right) => `f${left} ${right}i`).join(' '));
lines.push('office  ffi  fl ', ' first', 'one', '', 'Zażółć gęślą jaźń, İstanbul ğüşıöç, Привет мир', 'Ωραία μέρα, Tiếng Việt, Łódź');

// Lines are measured and written word by word, so no letter beside a space may take another shape for it.
test('a line is as wide as its words added up, also across faces and with repeated spaces', async () => {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const faces = await facesOf(pdf, ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese']);
  const whole = (text: string) => splitWordRuns(text, faces).reduce((sum, run) => sum + run.face.font.widthOfTextAtSize(run.text, 11), 0);
  const measure = createWordMeasurer(faces, 11);
  for (const line of lines) assert.ok(Math.abs(measure(line) - whole(line)) < 1e-6, `${line.slice(0, 40)}: ${measure(line)} and ${whole(line)}`);
});

test('a line written word by word is the same as the line written whole', async () => {
  const written = async (byWord: boolean) => {
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const faces = await facesOf(pdf, ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese']);
    if (byWord) faces.forEach(({ font }) => writeByWord(font));
    return lines.map((line) => splitWordRuns(line, faces).map((run) => run.face.font.encodeText(run.text).toString()));
  };
  assert.deepEqual(await written(true), await written(false));
});

// Review N-21: text boxes were printed twice, from mc:Choice and from mc:Fallback.
test('Word to PDF skips the mc:Fallback copy of a text box', () => {
  const source = readFileSync(new URL('../../services/officeDocument.ts', import.meta.url), 'utf8');
  assert.match(source, /element\.namespaceURI === MARKUP_COMPATIBILITY_NAMESPACE && element\.localName === 'Fallback'\) return;/);
  assert.match(source, /'http:\/\/schemas\.openxmlformats\.org\/markup-compatibility\/2006'/);
});
