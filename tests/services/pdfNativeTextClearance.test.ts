import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import fontkit from '@pdf-lib/fontkit';
import { init } from '@embedpdf/pdfium';
import { PDFDocument, PDFName, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { paragraphClearances } from '../../services/pdfNativeTextPlanning.ts';

// The editor is browser code: Vite resolves its extensionless imports and its `?url` WASM import.
const wasmPath = new URL('../../node_modules/@embedpdf/pdfium/dist/pdfium.wasm', import.meta.url);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@embedpdf/pdfium/pdfium.wasm?url') {
      return { url: `data:text/javascript,export default ${encodeURIComponent(JSON.stringify(wasmPath.href))}`, shortCircuit: true };
    }
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.includes('/services/')) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, options?: RequestInit) => (
  String(input).startsWith('file:') ? new Response(readFileSync(new URL(String(input)))) : realFetch(input, options)
)) as typeof fetch;
const { clearNativePdfTextInAreas, verifyPdfTextRunsFitWithinPage } = await import('../../services/pdfNativeTextEditor.ts');

type Rect = [number, number, number, number];
type Glyph = { text: string; box: Rect; fill: string; mode: number };

const engine = await init({ wasmBinary: readFileSync(wasmPath) });
const heap8 = () => (engine.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8;
engine.PDFiumExt_Init();

/** Every stored character on page 1, with its box, fill colour and render mode, read by PDFium. */
const glyphs = (bytes: Uint8Array): Glyph[] => {
  const heap = () => new DataView(heap8().buffer);
  const malloc = (size: number) => engine.pdfium.wasmExports.malloc(size);
  const free = (pointer: number) => engine.pdfium.wasmExports.free(pointer);
  const input = malloc(bytes.byteLength);
  heap8().set(bytes, input);
  const document = engine.FPDF_LoadMemDocument64(input, bytes.byteLength, '');
  const page = engine.FPDF_LoadPage(document, 0);
  const textPage = engine.FPDFText_LoadPage(page);
  const pointers = [malloc(8), malloc(8), malloc(8), malloc(8)];
  const result: Glyph[] = [];
  for (let index = 0; index < engine.FPDFText_CountChars(textPage); index += 1) {
    if (engine.FPDFText_IsGenerated(textPage, index) === 1) continue;
    engine.FPDFText_GetCharBox(textPage, index, pointers[0], pointers[1], pointers[2], pointers[3]);
    const [left, right, bottom, top] = pointers.map((pointer) => heap().getFloat64(pointer, true));
    engine.FPDFText_GetFillColor(textPage, index, pointers[0], pointers[1], pointers[2], pointers[3]);
    const fill = pointers.map((pointer) => heap().getUint32(pointer, true)).join(',');
    result.push({
      text: String.fromCodePoint(engine.FPDFText_GetUnicode(textPage, index)),
      box: [left, bottom, right, top],
      fill,
      mode: engine.FPDFTextObj_GetTextRenderMode(engine.FPDFText_GetTextObject(textPage, index)),
    });
  }
  pointers.forEach(free);
  engine.FPDFText_ClosePage(textPage);
  engine.FPDF_ClosePage(page);
  engine.FPDF_CloseDocument(document);
  free(input);
  return result;
};

const inside = (box: Rect, area: Rect) => box[0] >= area[0] && box[2] <= area[2] && box[1] >= area[1] && box[3] <= area[3];

/** A blank on a line the area covers, which redaction may drop with the glyphs beside it; it has no ink. */
const edgeBlank = (glyph: Glyph, area: Rect) => {
  const middle = (glyph.box[1] + glyph.box[3]) / 2;
  return !glyph.text.trim() && middle >= area[1] && middle <= area[3];
};

/** The glyphs outside `area` survive unchanged and the visible ones inside are gone. */
const assertOnlyAreaCleared = (before: Glyph[], allAfter: Glyph[], area: Rect) => {
  const kept = before.filter((glyph) => !inside(glyph.box, area) && !edgeBlank(glyph, area));
  const after = allAfter.filter((glyph) => !edgeBlank(glyph, area));
  assert.equal(after.filter((glyph) => glyph.text.trim() && inside(glyph.box, area)).length, 0, 'nothing visible is left in the area');
  assert.deepEqual(after.map((glyph) => glyph.text).join(''), kept.map((glyph) => glyph.text).join(''), 'outside text keeps its characters');
  kept.forEach((glyph, index) => {
    assert.equal(after[index].fill, glyph.fill, `${glyph.text} keeps its colour`);
    assert.equal(after[index].mode, glyph.mode, `${glyph.text} keeps its render mode`);
    glyph.box.forEach((side, at) => assert.ok(Math.abs(after[index].box[at] - side) <= 0.05, `${glyph.text} stays in place`));
  });
};

/** The area around the first `count` glyphs, as the editor would measure a paragraph from them. */
const areaOf = (all: Glyph[], from: number, count: number): Rect => {
  const boxes = all.slice(from, from + count).map((glyph) => glyph.box);
  return [
    Math.min(...boxes.map((box) => box[0])) - 0.5, Math.min(...boxes.map((box) => box[1])) - 2,
    Math.max(...boxes.map((box) => box[2])) + 0.5, Math.max(...boxes.map((box) => box[3])) + 1,
  ];
};

const withContent = async (draw: (pdf: PDFDocument, page: PDFPage, font: PDFFont) => string | Promise<string>) => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const content = await draw(pdf, page, font);
  if (content) page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream(content)));
  return pdf.save();
};

test('a contents line drawn as one object loses only its title, and its leader and page number stay put', async () => {
  const bytes = await withContent((pdf, page, font) => {
    page.drawText('Chapter 1 ....... 5', { x: 50, y: 200, size: 12, font });
    page.drawText('Untouched line', { x: 50, y: 170, size: 12, font });
    return '';
  });
  const before = glyphs(bytes);
  const area = areaOf(before, 0, 9);
  const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: area }]);
  assert.equal(cleared.uncleared, 0);
  assert.deepEqual(cleared.inks, [['#000000']]);
  const after = glyphs(cleared.bytes);
  assert.equal(after.map((glyph) => glyph.text).join('').trim(), '....... 5Untouched line');
  assertOnlyAreaCleared(before, after, area);
  // PDF.js, which the reader and search use, reads the same thing.
  const task = pdfjs.getDocument({ data: cleared.bytes.slice(), verbosity: 0 });
  const content = await (await (await task.promise).getPage(1)).getTextContent();
  const text = content.items.map((item) => ('str' in item ? item.str : '')).join(' ');
  await task.destroy();
  assert.match(text, /\.{7} 5/);
  assert.match(text, /Untouched line/);
  assert.doesNotMatch(text, /Chapter|1 \./);
});

test('kerned TJ glyphs, colour and stroke render mode outside the area keep their exact places', async () => {
  const bytes = await withContent((pdf, page, font) => {
    const name = page.node.newFontDictionary('F1', font.ref);
    return `BT 0.8 0.1 0.2 rg 0 0 1 RG 2 Tr /${name.asString().slice(1)} 14 Tf 40 200 Td `
      + '[(Intro) -180 (duction) -250 (.) -400 (.) 120 (.) -60 (12)] TJ ET';
  });
  const before = glyphs(bytes);
  assert.equal(before.map((glyph) => glyph.text).join(''), 'Introduction...12');
  const area = areaOf(before, 0, 12);
  const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: area }]);
  assert.equal(cleared.uncleared, 0);
  const after = glyphs(cleared.bytes);
  assert.equal(after.map((glyph) => glyph.text).join('').trim(), '...12');
  assert.equal(after[0].mode, 2);
  assertOnlyAreaCleared(before, after, area);
});

test('a heading and its body in one object: clearing the body keeps the heading', async () => {
  const bytes = await withContent((pdf, page, font) => {
    const name = page.node.newFontDictionary('F1', font.ref).asString().slice(1);
    return `BT /${name} 16 Tf 50 240 Td (Heading) Tj /${name} 11 Tf 0 -24 Td (Body text here.) Tj ET`;
  });
  const before = glyphs(bytes);
  const bodyStart = before.findIndex((glyph) => glyph.text === 'B');
  const area = areaOf(before, bodyStart, 'Body text here.'.length);
  const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: area }]);
  assert.equal(cleared.uncleared, 0);
  const after = glyphs(cleared.bytes);
  assert.equal(after.map((glyph) => glyph.text).join('').trim(), 'Heading');
  assertOnlyAreaCleared(before, after, area);
});

test('a subset font keeps its own character codes for the glyphs it keeps', async () => {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'), { subset: true });
  pdf.addPage([400, 300]).drawText('Résumé summary ....... 7', { x: 50, y: 200, size: 12, font });
  const bytes = await pdf.save();
  const before = glyphs(bytes);
  const area = areaOf(before, 0, 'Résumé summary'.length);
  const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: area }]);
  assert.equal(cleared.uncleared, 0);
  const after = glyphs(cleared.bytes);
  assert.equal(after.map((glyph) => glyph.text).join('').trim(), '....... 7');
  assertOnlyAreaCleared(before, after, area);
});

test('text inside a form loses only the glyphs in the area', async () => {
  const bytes = await withContent((pdf, page, font) => {
    const form = pdf.context.stream('BT /F1 12 Tf 0 0 Td (Section 2 ..... 9) Tj ET', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 30],
      Resources: { Font: { F1: font.ref } },
    });
    const name = page.node.newXObject('X1', pdf.context.register(form)).asString().slice(1);
    return `q 1 0 0 1 60 150 cm /${name} Do Q`;
  });
  const before = glyphs(bytes);
  const area = areaOf(before, 0, 'Section 2'.length);
  const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: area }]);
  assert.equal(cleared.uncleared, 0);
  const after = glyphs(cleared.bytes);
  assert.equal(after.map((glyph) => glyph.text).join('').trim(), '..... 9');
  assertOnlyAreaCleared(before, after, area);
});

test('a form shown twice is refused when clearing one copy would change the other', async () => {
  const bytes = await withContent((pdf, page, font) => {
    const form = pdf.context.stream('BT /F1 12 Tf 0 0 Td (Shared 3 ..... 4) Tj ET', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 30],
      Resources: { Font: { F1: font.ref } },
    });
    const name = page.node.newXObject('X1', pdf.context.register(form)).asString().slice(1);
    return `q 1 0 0 1 60 150 cm /${name} Do Q q 1 0 0 1 60 60 cm /${name} Do Q`;
  });
  const before = glyphs(bytes);
  const area = areaOf(before, 0, 'Shared 3'.length);
  const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: area }]);
  assert.ok(cleared.uncleared > 0);
  assert.deepEqual(glyphs(cleared.bytes), before, 'a refusal leaves the file as it was');
});

test('an italic overhang belongs only to the matching whole run, without widening the area', async () => {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(readFileSync('assets/fonts/pdf-edit/lookalike/Montserrat-BoldItalic.ttf'), { subset: true });
  const page = doc.addPage([520, 100]);
  const sourceText = 'Home index';
  const right = 25 + font.widthOfTextAtSize(sourceText, 24);
  page.drawText(sourceText, { x: 25, y: 40, size: 24, font });
  page.drawText('Keep', { x: right + 2, y: 40, size: 12 });
  const bytes = await doc.save();
  const before = glyphs(bytes);
  assert.ok(before[sourceText.length - 1].box[2] > right + 0.75, 'the x extends beyond normal rounding');
  const areas = (text: string, end = right) => paragraphClearances({
    pageIndex: 0, runDeletions: [{ sourceText: text, sourcePdfRect: [25, 40, end, 64] }],
  });
  for (const unsafe of [areas('Home indez'), areas(sourceText, right - 2)]) {
    const refused = await clearNativePdfTextInAreas(bytes, unsafe);
    assert.ok(refused.uncleared > 0);
    assert.deepEqual(glyphs(refused.bytes), before);
  }
  const target = areas(sourceText);
  const cleared = await clearNativePdfTextInAreas(bytes, target);
  assert.equal(cleared.uncleared, 0);
  assert.equal(target[0].pdfRect[2], right);
  assert.deepEqual(glyphs(cleared.bytes), before.slice(sourceText.length));
});

test('a glyph cut by the area edge is refused rather than half removed', async () => {
  const bytes = await withContent((pdf, page, font) => {
    page.drawText('Chapter 1 ....... 5', { x: 50, y: 200, size: 12, font });
    return '';
  });
  const before = glyphs(bytes);
  const area = areaOf(before, 0, 9);
  const h = before[1].box;
  area[2] = h[0] + (h[2] - h[0]) * 0.6;
  const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: area }]);
  assert.ok(cleared.uncleared > 0);
});

test('a neighbouring line whose descenders reach into the area is left alone and does not refuse', async () => {
  const bytes = await withContent((pdf, page, font) => {
    page.drawText('Typography gaps', { x: 50, y: 200, size: 12, font });
    page.drawText('Edited paragraph', { x: 50, y: 186, size: 12, font });
    return '';
  });
  const before = glyphs(bytes);
  const start = before.findIndex((glyph) => glyph.text === 'E');
  const area = areaOf(before, start, 'Edited paragraph'.length);
  const descender = Math.min(...before.slice(0, start).map((glyph) => glyph.box[1]));
  area[3] = descender + 1;
  const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: area }]);
  assert.equal(cleared.uncleared, 0);
  const after = glyphs(cleared.bytes);
  assert.equal(after.map((glyph) => glyph.text).join('').trim(), 'Typography gaps');
  after.forEach((glyph, index) => assert.deepEqual(glyph, before[index]));
});

test('a list label and its item in one object: clearing the item keeps the label', async () => {
  const bytes = await withContent((pdf, page, font) => {
    const name = page.node.newFontDictionary('F1', font.ref).asString().slice(1);
    return `BT /${name} 11 Tf 30 200 Td [((b)) -1300 (SBI Card allows the user to register.)] TJ ET`;
  });
  const before = glyphs(bytes);
  const start = before.findIndex((glyph) => glyph.text === 'S');
  const area = areaOf(before, start, 'SBI Card allows the user to register.'.length);
  const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: area }]);
  assert.equal(cleared.uncleared, 0);
  const after = glyphs(cleared.bytes);
  assert.equal(after.map((glyph) => glyph.text).join('').trim(), '(b)');
  assertOnlyAreaCleared(before, after, area);
});

/** Page 1's path objects with their bounds and colours, read by PDFium. */
const paths = (bytes: Uint8Array) => {
  const heap = () => new DataView(heap8().buffer);
  const malloc = (size: number) => engine.pdfium.wasmExports.malloc(size);
  const free = (pointer: number) => engine.pdfium.wasmExports.free(pointer);
  const input = malloc(bytes.byteLength);
  heap8().set(bytes, input);
  const document = engine.FPDF_LoadMemDocument64(input, bytes.byteLength, '');
  const page = engine.FPDF_LoadPage(document, 0);
  const pointers = [malloc(4), malloc(4), malloc(4), malloc(4)];
  const result: Array<{ box: Rect; fill: string; stroke: string }> = [];
  for (let index = 0; index < engine.FPDFPage_CountObjects(page); index += 1) {
    const object = engine.FPDFPage_GetObject(page, index);
    if (engine.FPDFPageObj_GetType(object) !== 2) continue;
    engine.FPDFPageObj_GetBounds(object, pointers[0], pointers[1], pointers[2], pointers[3]);
    const box = pointers.map((pointer) => heap().getFloat32(pointer, true)) as Rect;
    engine.FPDFPageObj_GetFillColor(object, pointers[0], pointers[1], pointers[2], pointers[3]);
    const fill = pointers.map((pointer) => heap().getUint32(pointer, true)).join(',');
    engine.FPDFPageObj_GetStrokeColor(object, pointers[0], pointers[1], pointers[2], pointers[3]);
    const stroke = pointers.map((pointer) => heap().getUint32(pointer, true)).join(',');
    result.push({ box, fill, stroke });
  }
  pointers.forEach(free);
  engine.FPDF_ClosePage(page);
  engine.FPDF_CloseDocument(document);
  free(input);
  return result;
};

test('a redrawn line ending in a hyphen verifies, though PDFium reads that hyphen as U+0002', async () => {
  const bytes = await withContent((pdf, page, font) => {
    page.drawText('pre-trained BERT. As a re-', { x: 50, y: 200, size: 12, font });
    page.drawText('sult, the model works.', { x: 50, y: 186, size: 12, font });
    return '';
  });
  assert.ok(glyphs(bytes).some((glyph) => glyph.text === '\u0002'), 'PDFium marks the line-end hyphen');
  await verifyPdfTextRunsFitWithinPage(bytes, [{ pageIndex: 0, text: 'pre-trained BERT. As a re-', x: 50, y: 200 }]);
});

/** A page with a PANTONE spot-colour band, as print-ready documents carry. */
const withSpotColour = (text: (page: PDFPage, font: PDFFont) => void) => async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const tint = pdf.context.obj({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [1, 0.45, 0, 0.18], N: 1 });
  const space = pdf.context.obj([PDFName.of('Separation'), PDFName.of('PANTONE 301 C'), PDFName.of('DeviceCMYK'), tint]);
  const resources = page.node.normalizedEntries().Resources;
  resources.set(PDFName.of('ColorSpace'), pdf.context.obj({ CS0: space }));
  text(page, font);
  // Black already occurs in the artwork. A set of colours alone would accept two black bands.
  const band = pdf.context.stream('q /CS0 cs 1 scn 20 240 360 40 re f Q q 0 g 20 20 360 10 re f Q');
  const contents = page.node.normalizedEntries().Contents;
  contents?.push(pdf.context.register(band));
  return pdf.save();
};

test('glyph removal on a page with a spot colour never writes the colour back as black', async () => {
  const bytes = await withSpotColour((page, font) => page.drawText('Chapter 1 ....... 5', { x: 50, y: 200, size: 12, font }))();
  const band = paths(bytes);
  const before = glyphs(bytes);
  const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: areaOf(before, 0, 9) }]);
  assert.ok(cleared.uncleared > 0, 'PDFium redaction rewrites Separation colours as process black, so it is refused');
  assert.deepEqual(glyphs(cleared.bytes), before, 'a refusal leaves the file as it was');
  assert.deepEqual(paths(cleared.bytes), band);
});

test('removing a whole text object on a spot-colour page either keeps the colour or refuses', async () => {
  const bytes = await withSpotColour((page, font) => {
    page.drawText('Remove me', { x: 50, y: 200, size: 12, font });
    page.drawText('Keep me', { x: 50, y: 150, size: 12, font });
  })();
  const band = paths(bytes);
  const before = glyphs(bytes);
  try {
    const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: areaOf(before, 0, 'Remove me'.length) }]);
    assert.equal(cleared.uncleared, 0);
    assert.deepEqual(paths(cleared.bytes), band, 'the band keeps its colour');
  } catch (error) {
    // Reported as a direct-edit refusal, so the editor keeps only this paragraph unsaved.
    assert.match(String((error as Error).message), /^Direct text edit failed: a serialized PDF text color changed/);
  }
});

test('outline copies drawn over each removed glyph go with it; other drawings stay', async () => {
  const text = 'GHOST';
  const draft = await withContent((pdf, page, font) => {
    page.drawText(text, { x: 60, y: 200, size: 20, font });
    page.drawText('Other', { x: 60, y: 120, size: 20, font });
    return '';
  });
  const letters = glyphs(draft);
  const bytes = await withContent((pdf, page, font) => {
    page.drawText(text, { x: 60, y: 200, size: 20, font });
    page.drawText('Other', { x: 60, y: 120, size: 20, font });
    for (const { box } of letters.slice(0, text.length)) {
      page.drawRectangle({ x: box[0], y: box[1], width: box[2] - box[0], height: box[3] - box[1], borderColor: rgb(0, 0, 0), borderWidth: 0.24 });
    }
    const box = letters[text.length].box;
    // A box around one letter of another word, and a rule: neither is a ghost.
    page.drawRectangle({ x: box[0], y: box[1], width: box[2] - box[0], height: box[3] - box[1], borderColor: rgb(0, 0, 0), borderWidth: 0.24 });
    page.drawRectangle({ x: 60, y: 195, width: 200, height: 0.5, color: rgb(0, 0, 0) });
    return '';
  });
  assert.equal(paths(bytes).length, text.length + 2);
  const area = areaOf(glyphs(bytes), 0, text.length);
  const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: area }]);
  assert.equal(cleared.uncleared, 0);
  assert.equal(paths(cleared.bytes).length, 2, 'only the outline copies of GHOST are removed');
  assert.equal(glyphs(cleared.bytes).map((glyph) => glyph.text).join('').trim(), 'Other');
});

test('a single box around one removed glyph is not taken for an outline copy', async () => {
  const draft = await withContent((pdf, page, font) => {
    page.drawText('X marks', { x: 60, y: 200, size: 20, font });
    return '';
  });
  const box = glyphs(draft)[0].box;
  const bytes = await withContent((pdf, page, font) => {
    page.drawText('X marks', { x: 60, y: 200, size: 20, font });
    page.drawRectangle({ x: box[0], y: box[1], width: box[2] - box[0], height: box[3] - box[1], borderColor: rgb(0, 0, 0), borderWidth: 0.5 });
    return '';
  });
  const area = areaOf(glyphs(bytes), 0, 'X marks'.length);
  const cleared = await clearNativePdfTextInAreas(bytes, [{ pageIndex: 0, pdfRect: area }]);
  assert.equal(cleared.uncleared, 0);
  assert.equal(paths(cleared.bytes).length, 1);
});
