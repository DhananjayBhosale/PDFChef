import assert from 'node:assert/strict';
import test from 'node:test';
import { ligatureExpansion, misreadLigatures } from '../../services/pdfLigatureText.ts';

test('ligature glyph names spell their letters', () => {
  assert.equal(ligatureExpansion('fl'), 'fl');
  assert.equal(ligatureExpansion('f_f_i'), 'ffi');
  assert.equal(ligatureExpansion('uniFB01'), 'fi');
  assert.equal(ligatureExpansion('fi.alt'), 'fi');
  assert.equal(ligatureExpansion('f'), null);
  assert.equal(ligatureExpansion('period'), null);
});

// Found in a children's book: the text map read the fl ligature as "f", so a redraw wrote "Butterfy".
test('a ligature the text map reads as its first letter is found from its glyph name', () => {
  const text = [undefined, 'L', 'e', 'a', 'r', 'n', ' ', 's', 'i', 'g', 'h', 't', 'B', 'u', 'f', 'y', 'l', 'f'];
  // The program's slots start with .notdef for code 0, which has no text: one slot ahead.
  const glyphs = ['.notdef', 'L', 'e', 'a', 'r', 'n', 'space', 's', 'i', 'g', 'h', 't', 'B', 'u', 'fl', 'y', 'l', 'f'];
  const codes = text.map((_, code) => code).filter((code) => text[code] !== undefined);
  const misread = misreadLigatures((code) => text[code], codes, (_code, rank) => glyphs[rank]);
  assert.deepEqual([...misread], [[14, 'fl']]);
});

test('names are not believed when the slots do not line up with the letters', () => {
  const text = ['a', 'b', 'c', 'd', 'e', 'f'];
  const glyphs = ['x', 'y', 'z', 'w', 'v', 'fl'];
  assert.equal(misreadLigatures((code) => text[code], [0, 1, 2, 3, 4, 5], (_code, rank) => glyphs[rank]).size, 0);
});
