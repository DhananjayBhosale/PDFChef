import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import fontkit from '@pdf-lib/fontkit';
import { rebuildFont, type RebuildSource } from '../../services/pdfFontRebuild.ts';
import { pdfAdvances } from '../../services/pdfFontResolution.ts';

const LIBERATION = 'node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf';

/** Liberation with every advance 1000, as PDF.js hands back a converted Type 1 program. */
const flattened = () => {
  const real = fontkit.create(readFileSync(LIBERATION)) as unknown as RebuildSource;
  return {
    ...real,
    unitsPerEm: real.unitsPerEm,
    characterSet: real.characterSet,
    glyphForCodePoint: (codePoint: number) => {
      const glyph = real.glyphForCodePoint(codePoint);
      return { id: glyph.id, path: glyph.path, advanceWidth: real.unitsPerEm };
    },
  } as RebuildSource;
};

test('a rebuilt Type 1 font takes the PDF /Widths when the program gives every glyph 1000', () => {
  const source = flattened();
  // /Widths by code and the text map: "f" twice, the wider being an fl ligature.
  const advances = pdfAdvances({ 1: 556, 2: 278, 3: 500, 4: 278, 5: 556 }, { _map: [null, 'a', 'l', 'y', 'f', 'f'] });
  assert.equal(advances.get('f'.codePointAt(0)!), 278, 'the narrower of two codes read as "f" is the letter');
  const rebuilt = rebuildFont(source, { name: 'BAAAAA+OpenDyslexic', bold: false, italic: false, advances })!;
  const face = fontkit.create(rebuilt.bytes);
  const upm = face.unitsPerEm;
  assert.equal(face.glyphForCodePoint('a'.codePointAt(0)!).advanceWidth, Math.round(556 * upm / 1000));
  assert.equal(face.glyphForCodePoint('l'.codePointAt(0)!).advanceWidth, Math.round(278 * upm / 1000));
});

test('a program whose advances agree with the PDF keeps its own', () => {
  const real = fontkit.create(readFileSync(LIBERATION)) as unknown as RebuildSource;
  const a = real.glyphForCodePoint(97).advanceWidth * 1000 / real.unitsPerEm;
  // One wrong width (a text map naming a glyph wrongly) does not override the program.
  const advances = new Map([[97, a], [98, 556], [99, 500], [100, 900]]);
  const face = fontkit.create(rebuildFont(real, { name: 'X', bold: false, italic: false, advances })!.bytes);
  assert.equal(face.glyphForCodePoint(100).advanceWidth, real.glyphForCodePoint(100).advanceWidth);
});
