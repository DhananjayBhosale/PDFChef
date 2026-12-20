import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import fontkit from '@pdf-lib/fontkit';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  canDrawEmbeddedText,
  embeddedPdfFont,
  loadDocumentEmbeddedFonts,
  matchingEditFont,
  matchingEmbeddedPdfFont,
  measureEmbeddedText,
  prepareEditFonts,
  releaseDocumentEmbeddedFonts,
  type EditFontSource,
} from '../../services/pdfEmbeddedFonts.ts';
import { hasSerifs, pathToContours, rebuildFont, stemRatio, xHeightOf, type RebuildSource } from '../../services/pdfFontRebuild.ts';
import { programEmbeds } from '../../services/pdfEmbeddedFonts.ts';
import { chooseLookalike, weightFromName } from '../../services/pdfLookalikeFonts.ts';
import { buildFontDescriptor, classifyFont } from '../../services/pdfFontResolution.ts';
import { measureParagraphText } from '../../services/pdfParagraphLayout.ts';

const LIBERATION = 'node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf';
const HOLEY = 'tests/fixtures/fonts/HoleySans-Regular.ttf';
const readFont = (path: string) => fontkit.create(readFileSync(path)) as unknown as RebuildSource & { numGlyphs: number; postscriptName: string };
const readLookalike = (url: string) => readFile(new URL(url));

test('a rebuilt font keeps the original outlines and advances and is a valid TrueType program', () => {
  const source = readFont(LIBERATION);
  const rebuilt = rebuildFont(source, { name: 'ABCDEF+LiberationSans', bold: false, italic: false })!;
  const face = fontkit.create(rebuilt.bytes);
  assert.equal(face.postscriptName, 'LiberationSans', 'the subset tag is dropped from the saved name');
  for (const letter of 'AVgz0&') {
    const before = source.glyphForCodePoint(letter.codePointAt(0)!) as any;
    const after = face.glyphForCodePoint(letter.codePointAt(0)!);
    assert.ok(after.id > 0, `${letter} is mapped`);
    assert.equal(after.advanceWidth, before.advanceWidth, `${letter} keeps its advance`);
    for (const side of ['minX', 'minY', 'maxX', 'maxY'] as const) {
      assert.ok(Math.abs(after.bbox[side] - before.bbox[side]) <= 1, `${letter} keeps its outline (${side})`);
    }
  }
  assert.equal(rebuilt.filled.size, 0);
});

test('cubic outlines (Type 1 and CFF fonts) are converted to quadratic contours that stay on the curve', () => {
  // A quarter circle of radius 1000 as one cubic.
  const k = 552.28;
  const contours = pathToContours([
    { command: 'moveTo', args: [1000, 0] },
    { command: 'bezierCurveTo', args: [1000, k, k, 1000, 0, 1000] },
    { command: 'lineTo', args: [0, 0] },
    { command: 'closePath', args: [] },
  ], 1);
  assert.equal(contours.length, 1);
  const onCurve = contours[0].filter((point) => point.on && point.x > 0 && point.y > 0);
  assert.ok(onCurve.length >= 1, 'the curve is split into several quadratics');
  for (const point of onCurve) assert.ok(Math.abs(Math.hypot(point.x, point.y) - 1000) < 1.5, 'split points lie on the circle');
});

test('letters a subset kept in its map without outlines are not drawn, and are filled at the original x-height', () => {
  const holey = readFont(HOLEY);
  const plain = rebuildFont(holey, { name: 'HoleySans-Regular', bold: false, italic: false })!;
  assert.ok(plain.codePoints.has(0x41) && plain.codePoints.has(0x78));
  assert.equal(plain.codePoints.has(0x7a), false, 'z has no outline in the subset, so it is not mapped');
  assert.equal(plain.codePoints.has(0x62), false, 'nor is b');

  const fill = readFont('assets/fonts/pdf-edit/lookalike/OpenSans-Regular.ttf');
  const filled = rebuildFont(holey, {
    name: 'HoleySans-Regular', bold: false, italic: false, fill: { source: fill, codePoints: fill.characterSet },
  })!;
  assert.ok(filled.filled.has(0x7a) && filled.filled.has(0x62) && filled.filled.has(0x71));
  assert.equal(filled.filled.has(0x41), false, 'the original A is kept');
  const face = fontkit.create(filled.bytes);
  const xTop = face.glyphForCodePoint(0x78).bbox.maxY;
  const zTop = face.glyphForCodePoint(0x7a).bbox.maxY;
  assert.ok(Math.abs(zTop - xTop) <= xTop * 0.03, `a filled z stands as tall as the original x (${zTop} vs ${xTop})`);
});

test('the lookalike is the same family by name, then the closest measured family, in the right weight and slant', () => {
  const sans = { klass: 'sans-serif' as const, bold: false, italic: false };
  assert.equal(chooseLookalike({ ...sans, psName: 'WPLAPA+Inter-Regular' }), 'Inter-Regular');
  assert.equal(chooseLookalike({ ...sans, psName: 'WPLAPA+Montserrat-Thin' }), 'Montserrat-Thin');
  assert.equal(chooseLookalike({ ...sans, psName: 'Montserrat-SemiBold' }), 'Montserrat-SemiBold');
  assert.equal(chooseLookalike({ ...sans, psName: 'ABCDEF+Calibri-BoldItalic', bold: true, italic: true }), 'ChefFillOffice-BoldItalic');
  assert.equal(chooseLookalike({ ...sans, psName: 'ArialMT' }), 'ChefFillSans-Regular');
  assert.equal(chooseLookalike({ psName: 'XYZABC+CMR10', klass: 'serif', bold: false, italic: false }), 'ChefFillSerif-Regular');
  assert.equal(chooseLookalike({ psName: 'NimbusRomNo9L-Medi', klass: 'serif', bold: false, italic: false }), 'ChefFillSerif-Bold');
  assert.equal(chooseLookalike({ psName: 'SFTT1000', klass: 'monospace', bold: false, italic: false }), 'ChefFillMono-Regular');
  // An unknown humanist sans measured like Open Sans gets Open Sans, not the Helvetica stand-in.
  const openSans = readFont('assets/fonts/pdf-edit/lookalike/OpenSans-Regular.ttf');
  const xHeight = openSans.glyphForCodePoint(0x78) as any;
  const widths = [...'abcdefghijklmnopqrstuvwxyz'].map((letter) =>
    openSans.glyphForCodePoint(letter.codePointAt(0)!).advanceWidth / xHeight.bbox.maxY);
  assert.equal(chooseLookalike({ ...sans, psName: 'QWERTY+SomeOfficeSans', widths, capRatio: 1.334 }), 'OpenSans-Regular');
  assert.equal(weightFromName('SariOffc-Medium', false), 500);
  assert.equal(weightFromName('CMBX10', false), 700);
});

async function documentWith(fontPath: string, text: string) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(readFileSync(fontPath));
  pdf.addPage().drawText(text, { font, size: 16 });
  const bytes = await pdf.save();
  const descriptor = pdf.context.enumerateIndirectObjects().map(([, value]) => value).find((value) =>
    value instanceof PDFDict && value.get(PDFName.of('Type'))?.toString() === '/FontDescriptor') as PDFDict;
  const psName = (descriptor.get(PDFName.of('FontName')) as PDFName).decodeText();
  return { file: new File([bytes], 'holey.pdf'), psName };
}

test('a subset letter without an outline is not drawn with the original font, and a rebuilt font fills it', async () => {
  const { file, psName } = await documentWith(HOLEY, 'Annex text');
  await loadDocumentEmbeddedFonts(file);
  assert.ok(matchingEmbeddedPdfFont(file, psName, 'Annex'), 'letters with outlines use the original program');
  assert.equal(matchingEmbeddedPdfFont(file, psName, 'zebra'), null,
    'z and b would save as blank space, so the original program must not draw them');

  const source: EditFontSource = {
    key: 'f1', psName, loadedName: 'g_d0_f1', data: new Uint8Array(readFileSync(HOLEY)),
    isType3: false, vertical: false, bold: false, italic: false, klass: 'sans-serif', fontMatrix: null,
  };
  assert.equal(await prepareEditFonts(file, [source], readLookalike), true);
  assert.equal(await prepareEditFonts(file, [source], readLookalike), false, 'each font is rebuilt once');
  const id = matchingEditFont(file, source, 'zebra Annex');
  assert.ok(id, 'the rebuilt font draws both its own and filled letters');
  assert.equal(embeddedPdfFont(id!)!.rebuilt, true);
  assert.ok(canDrawEmbeddedText('zebra Annex', id!));
  assert.equal(matchingEditFont(file, source, '日本'), null, 'text no font here can draw still falls back');

  // The saved PDF draws the filled letters and reads back as the typed text.
  const out = await PDFDocument.create();
  out.registerFontkit(fontkit);
  const embedded = await out.embedFont(embeddedPdfFont(id!)!.bytes, { subset: true });
  out.addPage([300, 100]).drawText('zebra Annex', { font: embedded, size: 12, x: 10, y: 40 });
  assert.ok(Math.abs(embedded.widthOfTextAtSize('zebra Annex', 12) - measureEmbeddedText('zebra Annex', id!, 12)) < 0.001);
  const task = pdfjs.getDocument({ data: await out.save(), verbosity: 0 });
  try {
    const page = await (await task.promise).getPage(1);
    const text = (await page.getTextContent()).items.map((item: any) => item.str).join('');
    assert.equal(text, 'zebra Annex');
  } finally {
    await task.destroy();
  }
  releaseDocumentEmbeddedFonts(file);
  assert.equal(embeddedPdfFont(id!), undefined, 'releasing the document frees the rebuilt font');
});

test('character spacing the original was set with widens or narrows the redraw by the same amount', () => {
  const face = { family: 'Helvetica', bold: false, italic: false };
  const natural = measureParagraphText('Agreement', face, 10);
  const tracked = measureParagraphText('Agreement', { ...face, tracking: -0.085 }, 10);
  assert.ok(Math.abs(tracked - (natural - 0.085 * 10 * 9)) < 1e-9);
});

test('serifs are read from the letters themselves, so an unfamiliar serif family gets a serif fill', () => {
  assert.equal(hasSerifs(readFont(LIBERATION)), false);
  assert.equal(hasSerifs(readFont('assets/fonts/pdf-edit/lookalike/Inter-Bold.ttf')), false);
  assert.equal(hasSerifs(readFont('assets/fonts/pdf-edit/lookalike/ChefFillSerif-Regular.ttf')), true);
  assert.equal(hasSerifs(readFont('assets/fonts/pdf-edit/lookalike/NotoSerif-Italic.ttf')), true);
  const serif = readFont('assets/fonts/pdf-edit/lookalike/NotoSerif-Regular.ttf');
  const xHeight = xHeightOf(serif)!;
  const widths = [...'abcdefghijklmnopqrstuvwxyz'].map((letter) =>
    serif.glyphForCodePoint(letter.codePointAt(0)!).advanceWidth / xHeight);
  assert.equal(chooseLookalike({ psName: 'CSJDMQ+BodoniBT-Book', klass: 'serif', bold: false, italic: false, widths }), 'NotoSerif-Regular');
});

test('the fill weight follows the stems the PDF font is drawn with, not its name', () => {
  const stems = ['Thin', 'ExtraLight', 'Light', 'Regular', 'Medium', 'SemiBold', 'Bold']
    .map((weight) => stemRatio(readFont(`assets/fonts/pdf-edit/lookalike/Inter-${weight}.ttf`))!);
  stems.forEach((stem, index) => index && assert.ok(stem > stems[index - 1], 'heavier weights measure thicker stems'));
  // A brochure's "Inter-Regular" drawn at hairline weight gets a hairline fill, and a
  // "Montserrat-Thin" that is really drawn at regular weight gets the regular one.
  const sans = { klass: 'sans-serif' as const, bold: false, italic: false };
  assert.equal(chooseLookalike({ ...sans, psName: 'WPLAPA+Inter-Regular', stem: stems[0] * 1.02 }), 'Inter-Thin');
  const montserrat = stemRatio(readFont('assets/fonts/pdf-edit/lookalike/Montserrat-Regular.ttf'));
  assert.equal(chooseLookalike({ ...sans, psName: 'WPLAPA+Montserrat-Thin', stem: montserrat }), 'Montserrat-Regular');
  assert.equal(chooseLookalike({ ...sans, psName: 'ArialMT', stem: stemRatio(readFont(LIBERATION)) }), 'ChefFillSans-Regular');
  assert.equal(chooseLookalike({ ...sans, psName: 'Foo-Italic', italic: true, stem: 0.2 }), 'ChefFillSans-BoldItalic');
});

/** The same TrueType program with one table left out of its directory (XeTeX and Microsoft Print to PDF subsets have no `post`). */
const withoutTable = (bytes: Uint8Array, tag: string) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(4);
  const tables = Array.from({ length: count }, (_, index) => {
    const at = 12 + index * 16;
    return {
      tag: String.fromCharCode(...bytes.subarray(at, at + 4)),
      checksum: view.getUint32(at + 4), offset: view.getUint32(at + 8), length: view.getUint32(at + 12),
    };
  }).filter((table) => table.tag !== tag);
  const header = 12 + tables.length * 16;
  const size = tables.reduce((total, table) => total + ((table.length + 3) & ~3), header);
  const out = new Uint8Array(size);
  const write = new DataView(out.buffer);
  out.set(bytes.subarray(0, 4));
  write.setUint16(4, tables.length);
  let cursor = header;
  tables.forEach((table, index) => {
    const at = 12 + index * 16;
    out.set(Array.from(table.tag, (c) => c.charCodeAt(0)), at);
    write.setUint32(at + 4, table.checksum);
    write.setUint32(at + 8, cursor);
    write.setUint32(at + 12, table.length);
    out.set(bytes.subarray(table.offset, table.offset + table.length), cursor);
    cursor += (table.length + 3) & ~3;
  });
  return out;
};

// Rounds 02-04 (resume-awesomecv, it-inps-allA, ja-luatexja): a document font without a `post`
// table made fontkit's italicAngle getter throw, so the rebuild failed and pdf-lib, which reads the
// same getter lazily inside save(), lost every edit with "Unable to save the edited PDF".
test('a font without a post table is rebuilt with one and never embedded raw', async () => {
  const original = new Uint8Array(readFileSync(LIBERATION));
  const stripped = withoutTable(original, 'post');
  const face = fontkit.create(stripped) as unknown as RebuildSource;
  assert.throws(() => face.italicAngle, 'fontkit throws for a missing post table');
  assert.equal(programEmbeds(fontkit.create(original)), true);
  assert.equal(programEmbeds(face), false, 'the raw program is not offered to pdf-lib');
  const rebuilt = rebuildFont(face, { name: 'ABCDEF+NoPost', bold: false, italic: false });
  assert.ok(rebuilt, 'the rebuild does not throw');
  const again = fontkit.create(rebuilt!.bytes);
  assert.equal(again.italicAngle, 0);
  assert.equal(programEmbeds(again), true, 'the rebuilt copy writes a post table');
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(rebuilt!.bytes, { subset: true });
  pdf.addPage().drawText('Saved', { font, size: 12, x: 20, y: 20 });
  assert.ok((await pdf.save()).length > 0);
});

// r04 resume-awesomecv (XeTeX): a space glyph with no advance ran redrawn words together.
test('a space glyph with no advance is rebuilt with a real one; a font without a space is left alone', () => {
  const source = readFont(LIBERATION);
  const zero: RebuildSource = {
    ...source, unitsPerEm: source.unitsPerEm, characterSet: source.characterSet,
    glyphForCodePoint: (codePoint) => {
      const glyph = source.glyphForCodePoint(codePoint);
      return codePoint === 0x20 ? { id: glyph.id, advanceWidth: 0, path: { commands: [] } } : glyph;
    },
  };
  const rebuilt = fontkit.create(rebuildFont(zero, { name: 'ABCDEF+ZeroSpace', bold: false, italic: false })!.bytes);
  assert.equal(rebuilt.glyphForCodePoint(0x20).advanceWidth, Math.round(rebuilt.unitsPerEm / 3));
  const stated = fontkit.create(rebuildFont(zero, { name: 'ABCDEF+ZeroSpace', bold: false, italic: false, advances: new Map([[0x20, 250]]) })!.bytes);
  assert.equal(stated.glyphForCodePoint(0x20).advanceWidth, Math.round(stated.unitsPerEm / 4));
  const none: RebuildSource = { ...zero, characterSet: source.characterSet.filter((codePoint) => codePoint !== 0x20 && codePoint !== 0xa0) };
  const kept = fontkit.create(rebuildFont(none, { name: 'ABCDEF+NoSpace', bold: false, italic: false })!.bytes);
  assert.equal(kept.glyphForCodePoint(0x20).id, 0, 'a TeX font without a space keeps having none');
});

const lookalikes = 'assets/fonts/pdf-edit/lookalike';
const fontSubset = (font: RebuildSource, letters: string): RebuildSource => ({
  unitsPerEm: font.unitsPerEm,
  characterSet: [...letters].map(c => c.codePointAt(0)!),
  glyphForCodePoint: code => font.glyphForCodePoint(code),
});

test('prices with no Latin stem letters recover the face even when its internal name has the wrong weight', () => {
  const failures: string[] = [];
  for (const file of readdirSync(lookalikes).filter(file => file.endsWith('.ttf'))) {
    const name = file.slice(0, -4);
    const font = readFont(`${lookalikes}/${file}`);
    const psName = 'ABCDEF+' + font.postscriptName;
    const klass = classifyFont({ psName, fallbackFamily: 'sans-serif' });
    for (const digits of ['102.', '069', '18']) {
      const chosen = chooseLookalike({ psName, klass, bold: /bold/i.test(psName), italic: /italic/i.test(psName),
        stem: stemRatio(fontSubset(font, digits)) });
      if (chosen !== name) failures.push(`${digits}: ${name} → ${chosen}`);
    }
  }
  assert.deepEqual(failures, []);
});

test('numbers cannot override available letter stems or force a guess from a missing outline', () => {
  const light = readFont(`${lookalikes}/Inter-Light.ttf`);
  const bold = readFont(`${lookalikes}/Inter-Bold.ttf`);
  const letters = fontSubset(light, 'IlH');
  const mixed = fontSubset(bold, 'IlH012689');
  const digit = mixed.glyphForCodePoint;
  mixed.glyphForCodePoint = code => letters.characterSet.includes(code) ? letters.glyphForCodePoint(code) : digit(code);
  assert.equal(stemRatio(mixed), stemRatio(letters));
  assert.equal(stemRatio({ ...mixed, characterSet: [48], glyphForCodePoint: () => { throw new Error('broken 0'); } }), null);
  assert.equal(stemRatio(fontSubset(light, '.,-')), null);
});

test('a standalone t keeps its drawing code when the Unicode slot points at tti', () => {
  const face = readFont(LIBERATION);
  const t = face.glyphForCodePoint(116);
  const joined = face.glyphForCodePoint(87);
  const width = t.advanceWidth * 1000 / face.unitsPerEm;
  const source: RebuildSource = {
    unitsPerEm: face.unitsPerEm, characterSet: [116],
    glyphForCodePoint: code => code === 0xe001 ? t : joined,
  };
  const draw = (texts: string[], advance = width) => {
    const common = { widths: [0, advance, 900, advance], toUnicode: { _map: texts }, toFontChar: [0, 0xe001, 0xe002, 0xe003] };
    const d = buildFontDescriptor({ commonObjs: { get: () => common } }, 'f1', {});
    const result = rebuildFont(source, { ...d, name: 'Joined' })!;
    return fontkit.create(result.bytes).glyphForCodePoint(116).advanceWidth;
  };
  assert.equal(draw(['', 't', 'tti']), t.advanceWidth);
  assert.equal(draw(['', 't', 'tti', 't']), joined.advanceWidth, 'ambiguous standalone codes');
  assert.equal(draw(['', 't', 'tti'], width + 50), joined.advanceWidth, 'unproven advance');
  assert.equal(draw(['', 't', 'ff']), joined.advanceWidth, 'unrelated ligature');
});

test('a condensed fill scales the outline and advance together only with enough matching widths', () => {
  const face = readFont(LIBERATION);
  const draw = (name: string, letters: string) => {
    const source = fontSubset(face, letters);
    const advances = new Map(source.characterSet.map(code => [code, face.glyphForCodePoint(code).advanceWidth * 750 / face.unitsPerEm]));
    const result = rebuildFont(source, { name, bold: false, italic: false, advances, fill: { source: face, codePoints: [90] } })!;
    return fontkit.create(result.bytes).glyphForCodePoint(90);
  };
  const plain = draw('Plain', 'Hilmno');
  const narrow = draw('Plain-Condensed', 'Hilmno');
  assert.equal(narrow.advanceWidth, Math.round(plain.advanceWidth * 0.75));
  assert.equal(narrow.bbox.maxX, Math.round(plain.bbox.maxX * 0.75));
  assert.equal(narrow.bbox.maxY, plain.bbox.maxY);
  assert.equal(draw('Plain-Condensed', 'Him').advanceWidth, plain.advanceWidth);
});
