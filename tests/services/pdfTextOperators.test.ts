import test from 'node:test';
import assert from 'node:assert/strict';
import { contentOperators, rewriteShow } from '../../services/pdfTextOperators.ts';

test('escaped and nested literals, octal, line continuation, odd hex and comments retain byte offsets', () => {
  const source = '% (Fake) Tj\nBT [(a(b)\\(c\\)\\101\\\r\nd) -15 <00 9>] TJ ET';
  const ops = contentOperators(source);
  assert.deepEqual(ops.map(t => t.op), ['BT', 'TJ', 'ET']);
  assert.equal(String.fromCharCode(...ops[1].args[1].bytes), 'a(b)(c)Ad');
  assert.deepEqual(ops[1].args[3].bytes, [0, 144]);
  assert.equal(source.slice(ops[1].start, ops[1].end), source.slice(source.indexOf('['), -3));
});

test('an inline image can contain a false EI, text operators and unbalanced strings', () => {
  const data = ' EI BT (fake) Tj (';
  const ops = contentOperators('BI /W ' + data.length + ' /H 1 /BPC 8 /CS /G ID ' + data + ' EI BT (ok) Tj ET');
  assert.deepEqual(ops.map(t => t.op), ['BI', 'BT', 'Tj', 'ET']);
  assert.deepEqual(contentOperators('BI /F /A85 ID ab EI cd~> EI Q').map(t => t.op), ['BI', 'Q']);
  assert.throws(() => contentOperators('BI /F /Something ID abc EI'));
});

test('removing a range inside TJ preserves neighbouring bytes, kerning and advances', () => {
  const glyphs = [65, 66, 67, 68].map(code => ({ code, remove: code === 66 || code === 67, advance: 500.25 }));
  assert.equal(rewriteShow(contentOperators('[(AB) -40 <4344>] TJ')[0], glyphs, 1), '[<41> -500.25 -40 -500.25 <44>] TJ');
  assert.equal(rewriteShow(contentOperators('<0041004200430044> Tj')[0], glyphs, 2), '[<0041> -500.25 -500.25 <0044>] TJ');
});

test('the quote operators preserve spacing and line movement', () => {
  const one = [{ code: 65, remove: true, advance: 500 }];
  assert.equal(rewriteShow(contentOperators("(A) '")[0], one, 1), 'T* [-500] TJ');
  assert.equal(rewriteShow(contentOperators('2 1 (A) "')[0], one, 1), '2 Tw 1 Tc T* [-500] TJ');
});

test('incomplete tokens, wrong codes and broken composite strings are refused', () => {
  for (const source of ['(a', '[(a) Tj', '<0xy> Tj', '<< /P (a) ] BDC']) assert.throws(() => contentOperators(source));
  const one = [{ code: 65, remove: true, advance: 500 }];
  assert.throws(() => rewriteShow(contentOperators('(B) Tj')[0], one, 1));
  assert.throws(() => rewriteShow(contentOperators('[(A)(B)] TJ')[0], one, 2));
});

test('inline masks, palettes, named spaces and compressed images end at their real byte boundary', () => {
  for (const image of [
    '/IM true /W 8 /H 1 /D [1 0] ID \xff',
    '/W 1 /H 1 /BPC 8 /CS [/I /RGB 1 <000000ffffff>] ID \x00',
    '/W 1 /H 1 /BPC 8 /CS /Cs1 ID abc',
    '/W 1 /H 1 /BPC 8 /CS /G /F /Fl ID x\x9c\x63\x00\x00\x00\x01\x00\x01',
    '/F /DCT ID \xff\xd8\xff\xe1\x00\x08 EI \xff\xd9\xff\xd9',
    '/F [/A85] ID !!~>',
  ]) {
    assert.deepEqual(contentOperators('BI ' + image + ' EI BT (ok) Tj ET', key => key === '/Cs1' ? 3 : undefined)
      .map(op => op.op), ['BI', 'BT', 'Tj', 'ET']);
  }
  assert.throws(() => contentOperators('BI /F /Fl ID bad EI Q'));
  assert.throws(() => contentOperators('BI /F /DCT ID \xff\xd8 EI Q'));
});
