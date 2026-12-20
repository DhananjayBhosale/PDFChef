import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { loadStandInFonts, measureEmbeddedText, standInFont, embeddedPdfFont } from '../../services/pdfEmbeddedFonts.ts';
import { measureParagraphText } from '../../services/pdfParagraphLayout.ts';

const readLookalike = (url: string) => readFile(new URL(url));
const LOOKALIKE = new URL('../../assets/fonts/pdf-edit/lookalike/', import.meta.url);

test('every bundled lookalike draws ₹, € and A–Z a–z', () => {
  const files = readdirSync(LOOKALIKE).filter((name) => name.endsWith('.ttf'));
  assert.ok(files.length >= 60);
  for (const name of files) {
    const font = (fontkit as any).create(readFileSync(new URL(name, LOOKALIKE)));
    for (const character of '₹€AZaz') assert.ok(font.hasGlyphForCodePoint(character.codePointAt(0)), `${name} ${character}`);
  }
});

test('the standard faces\' stand-ins draw ₹, ł and ő at the standard widths', async () => {
  // Typing starts the load. Saving before it finishes needs to replan with the new fonts too.
  const typing = loadStandInFonts(async (url) => {
    if (url.endsWith('ChefFillMono-Italic.ttf')) throw new Error('Temporary load failure');
    return readLookalike(url);
  });
  const saving = loadStandInFonts(readLookalike);
  assert.deepEqual(await Promise.all([typing, saving]), [true, true]);
  const regular = standInFont({ family: 'Helvetica' }, '₹');
  assert.ok(regular);
  assert.equal(standInFont({ family: 'Courier', italic: true }, '₹'), null);
  assert.equal(await loadStandInFonts(readLookalike), true);
  assert.equal(standInFont({ family: 'Helvetica' }, '₹'), regular);
  assert.equal(await loadStandInFonts(readLookalike), false);
  for (const family of ['Helvetica', 'TimesRoman', 'Courier'] as const) {
    for (const [bold, italic] of [[false, false], [true, false], [false, true], [true, true]]) {
      const face = { family, bold, italic };
      const id = standInFont(face, '₹45,000.00 Łódź Győr');
      assert.ok(id, `${family} ${bold} ${italic}`);
      // Liberation is drawn to the standard metrics, so a redrawn line breaks where it did.
      const plain = 'Invoice total 45,000.00 paid';
      const standard = measureParagraphText(plain, face, 12);
      assert.ok(Math.abs(measureEmbeddedText(plain, id!, 12) - standard) / standard < 0.01, family);
      // ₹ takes a figure's width, like the digits it sits beside.
      assert.ok(Math.abs(measureEmbeddedText('₹', id!, 12) - measureParagraphText('0', face, 12)) < 0.05, family);
    }
  }
  assert.equal(standInFont({ family: 'Helvetica' }, '中文'), null);
});

test('a stand-in embeds and writes ₹', async () => {
  await loadStandInFonts(readLookalike);
  const id = standInFont({ family: 'Helvetica' }, '₹45,000.00')!;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(embeddedPdfFont(id)!.bytes, { subset: true });
  pdf.addPage().drawText('Total ₹45,000.00', { x: 50, y: 700, size: 12, font });
  assert.ok((await pdf.save()).length > 1000);
});
