/** Run against Vite dev. Read the output operators independently of the editor. */
import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { PDFDocument, PDFName, PDFDict, PDFRawStream, PDFString, PDFHexString, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const name = PDFName.of;
const profile = ['/System/Library/ColorSync/Profiles/sRGB Profile.icc', '/usr/share/color/icc/ghostscript/srgb.icc',
  'C:/Windows/System32/spool/drivers/color/sRGB Color Space Profile.icm'].find(existsSync);
const inks = ['0.45 g', '0 0 1 rg', '0 0 0 1 k', '/DeviceRGB cs 0 0 1 sc', '/Spot cs 1 scn', '/Lab cs 50 60 30 sc', '/ICC cs 0 0 1 scn'];
const source = async (content, print, opacity = false, face = StandardFonts.Courier) => {
  const doc = await PDFDocument.create();
  const p = doc.addPage([460, 420]);
  const font = await doc.embedFont(face);
  const spaces = {};
  if (print || content.includes('/Lab')) spaces.Lab = [name('Lab'), { WhitePoint: [0.9505, 1, 1.089] }];
  if (content.includes('/Spot')) spaces.Spot = [name('Separation'), name('Blue'), name('DeviceRGB'),
    { FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [0, 0, 1], N: 1 }];
  // With no system profile use the PDF's explicit alternate colour space.
  if (content.includes('/ICC')) spaces.ICC = [name('ICCBased'), doc.context.register(doc.context.flateStream(
    profile ? readFileSync(profile) : new Uint8Array(128), { N: 3, Alternate: 'DeviceRGB' }))];
  p.node.set(name('Resources'), doc.context.obj({ Font: { F: font.ref }, ColorSpace: spaces,
    ExtGState: { Solid: { ca: 1 }, A: { ca: opacity ? 0.3 : 1 }, B: { ca: opacity ? 0.6 : 1 } } }));
  const streams = content.split('\f').map(part => doc.context.register(doc.context.flateStream(part)));
  p.node.set(name('Contents'), streams.length === 1 ? streams[0] : doc.context.obj(streams));
  return Array.from(await doc.save());
};
const decode = s => Buffer.from(decodePDFRawStream(s).decode()).toString('latin1');
const samples = async (bytes, opacity) => {
  const task = pdfjs.getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  try {
    const list = await (await (await task.promise).getPage(1)).getOperatorList({ annotationMode: 0 });
    const colors = [];
    let rgb = '#000000';
    list.fnArray.forEach((op, i) => {
      if (op === pdfjs.OPS.setFillRGBColor) rgb = list.argsArray[i][0];
      if (op === pdfjs.OPS.showText) {
        const alpha = opacity ? (colors.length ? 0.6 : 0.3) : 1;
        colors.push('#' + rgb.slice(1).match(/../g).map(c =>
          Math.round(255 * (1 - alpha) + parseInt(c, 16) * alpha).toString(16).padStart(2, '0')).join(''));
      }
    });
    return colors;
  } finally { await task.destroy(); }
};
// The same label is painted over each path. Keep the original path commands,
// including redundant closing lines, since those triggered false refusals.
const backgrounds = [
  ['control: one re, h29',
    '44 292 200 29 re f'],
  ['two re in one fill (two table cells), h29',
    '44 292 200 29 re 250 292 100 29 re f'],
  ['two re in one fill, h25',
    '44 294 200 25 re 250 294 100 25 re f'],
  ['two re in one fill, h40 (control)',
    '44 286 200 40 re 250 286 100 40 re f'],
  ['rectangle as five points, h29',
    '44 292 m 244 292 l 244 321 l 44 321 l 44 292 l h f'],
  ['hexagon label, h29',
    '50 292 m 238 292 l 246 306.5 l 238 321 l 50 321 l 42 306.5 l h f'],
  ['rounded rectangle, two curves per corner, h29',
    '50 292 m 238 292 l 239.591 292.000 241.117 292.632 242.243 293.757 c '
      + '243.368 294.883 244.000 296.409 244.000 298.000 c 244 315 l '
      + '244.000 316.591 243.368 318.117 242.243 319.243 c 241.117 320.368 239.591 321.000 238.000 321.000 c '
      + '50 321 l 48.409 321.000 46.883 320.368 45.757 319.243 c 44.632 318.117 44.000 316.591 44.000 315.000 c '
      + '44 298 l 44.000 296.409 44.632 294.883 45.757 293.757 c 46.883 292.632 48.409 292.000 50.000 292.000 c '
      + 'h f'],
  ['rounded rectangle with a closing line, h29',
    '144 292 m 238 292 l 241.3138 292 244 294.6862 244 298 c 244 315 l 244 318.3138 241.3138 321 238 321 c '
      + '50 321 l 46.6862 321 44 318.3138 44 315 c 44 298 l 44 294.6862 46.6862 292 50 292 c 144 292 l h f'],
  ['ellipse, h29',
    '252 306.5 m 252 314.50835 203.6484 321 144 321 c 84.35159999999999 321 36 314.50835 36 306.5 c '
      + '36 298.49165 84.35159999999999 292 144 292 c 203.6484 292 252 298.49165 252 306.5 c h f'],
  ['rounded rectangle, one curve per corner, h29 (control)',
    '58.5 292 m 229.5 292 l 237.50835 292 244 298.49165 244 306.5 c 244 314.50835 237.50835 321 229.5 321 c '
      + '58.5 321 l 50.49165 321 44 314.50835 44 306.5 c 44 298.49165 50.49165 292 58.5 292 c h f'],
];

let total = 0, failed = 0;
async function check(label, fn) {
  total++;
  try { await fn(); console.log('PASS', label); }
  catch (e) { failed++; console.error('FAIL', label, e.message); }
}
// Exercise extraction, the editable field, planning and the real download.
// Read every text show in the result, including old streams and forms.
async function readLetters(data) {
  const job = pdfjs.getDocument({ data: Uint8Array.from(data), verbosity: 0 });
  try {
    const list = await (await (await job.promise).getPage(1)).getOperatorList({ annotationMode: 0 });
    const stack = [], letters = [];
    let state = { ink: '#000000', strokeAlpha: 1, alpha: 1, mode: 0, width: 1 };
    const ops = pdfjs.OPS;
    list.fnArray.forEach((op, i) => {
      const args = list.argsArray[i];
      if (op === ops.save || op === ops.paintFormXObjectBegin) stack.push({ ...state });
      if (op === ops.restore || op === ops.paintFormXObjectEnd) state = stack.pop();
      if (op === ops.setCharSpacing) state.spacing = args[0];
      if (op === ops.setTextRenderingMode) state.mode = args[0];
      if (op === ops.setLineJoin) state.join = args[0];
      if (op === ops.setLineCap) state.cap = args[0];
      if (op === ops.setMiterLimit) state.miter = args[0];
      if (op === ops.setDash) state.dash = args;
      if (op === ops.setLineWidth) state.width = args[0];
      if (op === ops.setFillRGBColor) state.ink = args[0].toLowerCase();
      if (op === ops.setGState) for (const [key, value] of args[0]) {
        if (key === 'ca') state.alpha = value;
        if (key === 'CA') state.strokeAlpha = value;
      }
      if (op === ops.showText) for (const glyph of args[0]) {
        if (glyph.unicode?.trim()) letters.push({ ...state, char: glyph.unicode });
      }
    });
    return letters;
  } finally { await job.destroy(); }
}

// Include custom checkbox artwork and fields with missing appearances.
// Both used to be replaced by pdf-lib's document-wide refresh.
async function formSample(line, acrobat = false) {
  const pdf = await PDFDocument.load(Uint8Array.from(await source(line + '(Pay later) Tj ET', true)));
  const page = pdf.getPage(0), form = pdf.getForm();
  const box = form.createCheckBox('verified');
  box.addToPage(page, { x: 40, y: 200, width: 15, height: 15 });
  const radio = form.createRadioGroup('method');
  for (const [i, option] of ['Card', 'Cash'].entries()) {
    radio.addOptionToPage(option, page, { x: 260 + 35 * i, y: 200, width: 15, height: 15 });
  }
  radio.select('Card');
  const text = form.createTextField('city');
  text.setText('Pune');
  text.addToPage(page, { x: 80, y: 200, width: 90, height: 20 });
  const list = form.createOptionList('choice');
  list.setOptions(['Yes', 'No']);
  list.select('Yes');
  list.addToPage(page, { x: 180, y: 200, width: 60, height: 40 });
  const custom = box.acroField.getWidgets()[0].dict.lookup(name('AP')).lookup(name('N'));
  custom.set(name('Off'), pdf.context.register(pdf.context.flateStream('0 0 1 rg 1 1 5 5 re f', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 15, 15],
  })));
  const on = custom.get(name('Off'));
  custom.set(name('Off'), pdf.context.register(pdf.context.flateStream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 15, 15] })));
  custom.set(name('Yes'), on);
  for (const widget of radio.acroField.getWidgets()) {
    const art = widget.dict.lookup(name('AP')).lookup(name('N'));
    art.set(widget.getOnValue(), on);
  }
  if (acrobat) {
    box.check();
    for (const field of [box, radio]) for (const widget of field.acroField.getWidgets()) {
      const ap = widget.dict.lookup(name('AP')), normal = ap.lookup(name('N'));
      ap.set(name('D'), normal.clone());
      normal.delete(name('Off'));
    }
  }
  for (const field of [text, list]) field.acroField.getWidgets()[0].dict.delete(name('AP'));
  return pdf.save({ updateFieldAppearances: false });
}

async function widgets(bytes) {
  const doc = await PDFDocument.load(Uint8Array.from(bytes));
  const dump = obj => {
    if (obj instanceof PDFRawStream) return Buffer.from(obj.contents).toString('base64');
    if (obj instanceof PDFDict) return Object.fromEntries(obj.keys().map(k => [String(k), dump(obj.lookup(k))]));
    return String(obj);
  };
  return doc.getForm().getFields().flatMap(field => field.acroField.getWidgets().map(widget => ({
    field: field.getName(), da: String(field.acroField.dict.lookup(name('DA'))), value: String(field.acroField.dict.lookup(name('V'))),
    state: String(widget.dict.lookup(name('AS'))), appearance: dump(widget.dict.lookup(name('AP'))),
  })));
}

async function signatureSample(line, kind) {
  const pdf = await PDFDocument.load(Uint8Array.from(await source(line + '(Pay later) Tj ET', false)));
  const signature = pdf.context.register(pdf.context.obj({
    FT: 'Sig', T: PDFString.of('Review'), Type: 'Annot', Subtype: 'Widget', Rect: [0, 0, 0, 0],
    ...(kind !== 'unsigned' ? { V: { Type: 'Sig', ByteRange: [0, 100, 200, 50], Contents: kind === 'prepared' ? PDFHexString.of('00000000') : PDFString.of('sample') } } : {}),
  }));
  if (kind === 'signed widget') pdf.getPage(0).node.addAnnot(signature);
  else pdf.catalog.set(name('AcroForm'), pdf.context.obj({
    Fields: [signature], ...(kind === 'signed without flags' ? {} : { SigFlags: 3 }),
  }));
  return pdf.save({ updateFieldAppearances: false });
}

async function layeredSample(line, kind = 'languages') {
  const pay = line + '(Pay later) Tj ET ';
  const content = {
    languages: '/OC /EN BDC ' + pay + 'EMC /OC /DE BDC 1 g 5 5 430 410 re f 0 g ' + line + '(Bitte zahlen) Tj ET EMC',
    panel: line + '(Hidden) Tj ET /OC /EN BDC 1 g 5 5 430 410 re f EMC 0 g ' + pay,
    nested: '/OC /EN BDC /OC /EN BDC ' + pay + 'EMC EMC',
    mixed: line + '/OC /EN BDC (Pay ) Tj EMC (later) Tj ET',
    form: '/Fm Do',
    reversed: '/OC /EN BDC BT /F 16 Tf 88.4 300 Td (later) Tj ET ' + line + '(Pay ) Tj ET EMC',
    single: '/OC /EN BDC ' + pay + 'EMC',
  };
  const pdf = await PDFDocument.load(Uint8Array.from(await source(content[kind], false)));
  const layer = label => pdf.context.register(pdf.context.obj({ Type: 'OCG', Name: PDFString.of(label) }));
  const EN = layer('English'), DE = layer('German');
  pdf.catalog.set(name('OCProperties'), pdf.context.obj({ OCGs: [EN, DE], D: { OFF: [DE], Order: [EN, DE] } }));
  pdf.getPage(0).node.Resources().set(name('Properties'), pdf.context.obj({ EN, DE }));
  if (kind === 'form') {
    const resources = pdf.getPage(0).node.Resources();
    resources.set(name('XObject'), pdf.context.obj({ Fm: pdf.context.register(pdf.context.flateStream(pay, {
      Type: 'XObject', Subtype: 'Form', OC: EN, BBox: [0, 0, 460, 420], Resources: { Font: resources.get(name('Font')) },
    })) }));
  }
  return pdf.save();
}

async function compareOutside(tab, bytes, output) {
  const result = await tab.evaluate(async ([before, after]) => {
    const { loadDisposablePDFDocument } = await import('/services/pdfBrowser.ts');
    const render = async data => {
      const doc = await loadDisposablePDFDocument(new File([Uint8Array.from(data)], 'check.pdf'));
      try {
        const page = await doc.getPage(1), viewport = page.getViewport({ scale: 2 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvas, viewport }).promise;
        return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      } finally { await doc.destroy(); }
    };
    const a = await render(before), b = await render(after);
    let inside = 0, outside = 0;
    for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) {
      const y = 420 - Math.floor(i / (4 * a.width)) / 2;
      if (y >= 294 && y <= 316) inside++;
      else outside++;
    }
    return { inside, outside };
  }, [Array.from(bytes), output]);
  assert.ok(result.inside > 0);
  assert.equal(result.outside, 0);
}

async function editorChecks(browser) {
  const maker = await browser.newPage();
  const chrome = async html => {
    await maker.setContent('<style>body{font:16px Arial;-webkit-print-color-adjust:exact}span{color:#777}</style>' + html);
    return maker.pdf({ printBackground: true });
  };
  const line = 'BT /F 16 Tf 50 300 Td ';
  const bold = '0.4 g 0.4 G 2 Tr 0.3 w (Note: ) Tj 0 Tr 0 g (pay later) Tj ET';
  const form = await PDFDocument.load(Uint8Array.from(await source('/Fm Do', false)));
  const resources = form.getPage(0).node.Resources();
  resources.set(name('XObject'), form.context.obj({ Fm: form.context.register(form.context.flateStream(
    line + '0.5 g (Form grey ) Tj 0 g (black later) Tj ET',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 460, 420], Resources: { Font: resources.get(name('Font')) } })) }));
  const greyForm = await form.save();
  resources.set(name('XObject'), form.context.obj({ Fm: form.context.register(form.context.flateStream(
    line + '0.1 0.5 0 0.2 k (Pay later) Tj ET',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 460, 420], Resources: { Font: resources.get(name('Font')) } })) }));
  const panel = await PDFDocument.load(Uint8Array.from(await source(line + '(Pay later) Tj ET /A gs /Sheet Do', false, true)));
  panel.getPage(0).node.Resources().set(name('XObject'), panel.context.obj({ Sheet: panel.context.register(panel.context.flateStream(
    '/Full gs 1 g 5 5 430 410 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 460, 420],
      Resources: { ExtGState: { Full: { ca: 1 } } }, Group: { S: 'Transparency' } })) }));
  const circle = '200 300 m 200 355 155 400 100 400 c 45 400 0 355 0 300 c 0 245 45 200 100 200 c 155 200 200 245 200 300 c h W n ';
  const clippedPair = (a, b, width = 148) => source(`q 49 296 ${width} 19 re W n ` + line + '(' + a +
    `) Tj ET Q q 49 276 ${width} 19 re W n BT /F 16 Tf 50 280 Td (` + b + ') Tj ET Q', false);
  // Helvetica at 14 pt. The plain Tj starts the amount at 85.014 pt,
  // while a patch positioned with kerning starts 1.68 pt earlier.
  const amount = (x, width, digits, margin = 1) => source('BT /F 14 Tf 50 300 Td (Total 1200 rupees) Tj ET ' +
    `1 g ${x - margin} 296 ${width + margin} 16 re f 0 g BT /F 14 Tf ${x} 300 Td (${digits}) Tj ET`,
    false, false, StandardFonts.Helvetica);
  const cases = [
    ['changed form', await formSample(line), 'later', 'today'],
    ['Acrobat form', await formSample(line, true), 'later', 'today'],
    ...await Promise.all(['signed', 'signed without flags', 'signed widget', 'unsigned', 'prepared'].map(async kind =>
      [kind, await signatureSample(line, kind), 'later', 'today'])),
    ['visible panel', await layeredSample(line, 'panel'), 'later', 'today'],
    ['nested layers', await layeredSample(line, 'nested'), 'later', 'today', true],
    ['layered form', await layeredSample(line, 'form'), 'later', 'today', true],
    ['mixed layers', await layeredSample(line, 'mixed'), 'later', 'today', true],
    ['single layer', await layeredSample(line, 'single'), 'later', 'today'],
    ['reversed layer', await layeredSample(line, 'reversed'), 'later', 'today'],
    ['circle inside', await source(circle + line + '(Pay later) Tj ET', false), 'later', 'today'],
    // Last letter ends just inside a chord, in its curve's uncertainty box.
    ['circle margin', await source(circle + 'BT /F 16 Tf 112.6 300 Td (Pay later) Tj ET', false), 'later', 'today', true],
    ['circle edge', await source(circle + 'BT /F 16 Tf 113 300 Td (Pay later) Tj ET', false), 'later', 'today', true],
    ['circle outside', await source(circle + 'BT /F 8 Tf 4 394 Td (Hide) Tj ET ' + line + '(Pay later) Tj ET', false), 'later', 'today'],
    ['offset patch', await source(line + '(Old) Tj ET 1 g 46 293 95 26 re f 0 g BT /F 16 Tf 98 300 Td (New) Tj ET BT /F 16 Tf 50 120 Td (Pay later) Tj ET', false), 'later', 'today'],
    ['partial patch', await source(line + '(Total 1200 rupees) Tj ET 1 g 105 296 20.2 18 re f 0 g BT /F 16 Tf 106 300 Td (15) Tj ET', false), 'rupees', 'dollars'],
    ['kerned amount', await amount(83.334, 15.568, '15'), 'rupees', 'dollars'],
    ['flush amount', await amount(98.902, 15.568, '75', 0), 'rupees', 'dollars'],
    ['exact amount', await amount(85.014, 15.568, '15'), 'rupees', 'dollars'],
    ['third of zero', await amount(83.334, 18.568, '15'), 'rupees', 'dollars'],
    ['touching next word', await amount(85.014, 36.028, '1500'), 'rupees', 'dollars'],
    ['longer amount', await amount(85.014, 39.92, '15000'), 'Total', 'Sum'],
    ['cut zero', await amount(85.014, 20.568, '15'), 'rupees', 'dollars', true],
    ['word rows', await clippedPair('Payment is due', 'Pay later here'), 'later', 'today'],
    ['wide word rows', await clippedPair('Payment is due', 'Pay later here', 300), 'later', 'today'],
    ['weekday rows', await clippedPair('Mon 12 Jan', 'Tue 13 Jan', 102), 'Mon', 'Monday'],
    ['repeated cells', await clippedPair('Payment is due', 'Payment is due'), 'due', 'late'],
    ['price cells', await clippedPair('$1 per annum', '$2 per annum'), 'annum', 'month'],
    ['translucent panel', await panel.save(), 'later', 'today'],
    ['Chrome adjacent cell', await chrome('<table style="table-layout:fixed;width:300px;border-collapse:collapse"><tr><td style="overflow:hidden;white-space:nowrap;border:1px solid;width:100px">Cell text that is too long</td><td style="border:1px solid">Other cell</td></tr></table>'), 'Other', 'Next'],
    ['Chrome omitted tail', await chrome('<div style="overflow:hidden;white-space:nowrap;width:150px">Visible start and then a long hidden tail of words</div><p>Keep this line</p>'), 'start', 'begin'],
    ['Chrome cut line', await chrome('<div style="font-size:14px;overflow:hidden;white-space:nowrap;width:150px">Visible start and then a long hidden tail of words</div><p style="font-size:14px">Keep this line</p>'), 'start', 'begin', true],
    ['white patch', await source(line + '(Total 1200 rupees) Tj ET 1 g 106.6 296 40.4 18 re f 0 g BT /F 16 Tf 107.6 300 Td (1500) Tj ET', false), '1500', '1800'],
    ['grey beside black', await chrome('Invoice <span>excluding tax</span> due later.'), 'later', 'today'],
    ['repeated spaces', await chrome('<p style="white-space:pre-wrap">One.  Two <span>grey words</span> due later.</p>'), 'later', 'today'],
    ['letter spacing', await chrome('<p style="letter-spacing:3px">SPACED HEADING <span>GREY PART</span> BLACK</p>'), 'BLACK', 'DARK'],
    ['Word TJ and q/Q', await source('q ' + line + '0.5 g [(Grey) -3 ( label )] TJ ET Q ' + line + '105.6 0 Td (later) Tj ET', false), 'later', 'today'],
    ['fake bold', await source(line + bold, true), 'later', 'today'],
    ['InDesign scaled Tm', await source('BT /F 1 Tf 12 0 0 12 50 300 Tm 0 0 0 1 k (Total ) Tj 0 0 0 0.5 k (later) Tj ET', true), 'later', 'today'],
    ['ordinary CMYK', await source(line + '0.1 0.5 0 0.2 k (Pay later) Tj ET', false), 'later', 'today'],
    ['CMYK redraw', await source(line + '0.1 0.5 0 0.2 k (Pay later) Tj ET', false), 'later', '₹100'],
    ['CMYK split contents', await source(line + '0.1 0.5 0 0.2 k [\f(Pay later)] TJ ET', false), 'later', '₹100'],
    ['CMYK native fallback', await source('/Span << /ActualText (Pay later) >> BDC ' + line +
      '0.1 0.5 0 0.2 k (Pay later) Tj ET EMC', false), 'later', '₹100'],
    ['colour reset', await source(line + '1 0 0 rg /DeviceRGB cs (Pay later) Tj ET', false), 'later', 'today'],
    ['inline pill', await source('0.9 g 75 298 m 110 298 l 116 306 l 110 314 l 75 314 l 69 306 l h f ' +
      line + '0 g (Pay later please) Tj ET', true), 'later', 'today'],
    ['connected shadow', await source('0.8 g 44 301 m 100 301 l 100 304 l 86 304 l 86 313 l 80 313 l 80 304 l 68 304 l 68 313 l 62 313 l 62 304 l 50 304 l 50 313 l 44 313 l h f ' +
      line + '0 g (Total) Tj ET', false), 'Total', 'Price', true],
    ['form', greyForm, 'later', 'today'],
    ['form CMYK', await form.save(), 'later', '₹100'],
    ['chevron', await source('0.9 g 40 292 m 205 292 l 215 303 l 205 314 l 40 314 l 50 303 l h f ' +
      line + '0 g (Pay later) Tj ET', false), 'later', 'today'],
    ['speech bubble', await source('0.9 g 40 292 m 200 292 l 200 314 l 70 314 l 64 322 l 60 314 l 40 314 l h f ' +
      line + '0 g (Pay later) Tj ET', false), 'later', 'today'],
    ['two part box', await source('0.9 g 40 292 78 26 re 118 292 78 26 re f ' +
      line + '0 g (Pay later) Tj ET', false), 'later', 'today'],
    ['partial copy', await source(line + '(Total amount due) Tj ET BT /F 16 Tf 107.9 300 Td (amount) Tj ET', false), 'amount', 'sum', true],
    ['lower shadow', await source('0.6 g BT /F 16 Tf 52 296 Td (Total amount due) Tj ET 0 g ' +
      line + '(Total amount due) Tj ET', false), 'amount', 'sum', true],
    ['hollow', await source('0 0 1 RG ' + line + '1 Tr (Pay later) Tj ET', false), 'later', 'today', true],
    ['two inks', await source('0 0 1 RG 1 0 0 rg ' + line + '2 Tr (Pay later) Tj ET', false), 'later', 'today', true],
    ['spot fake bold', await source('/Spot CS 1 SCN /Spot cs 1 scn 0.4 w ' + line + '2 Tr (Pay later) Tj ET', true), 'later', 'today'],
    ['untouched form', await formSample(line), 'later', 'today'],
    ['language layers', await layeredSample(line), 'later', 'today'],
    ['Chrome rounded card', await chrome('<div style="border-radius:12px;overflow:hidden;padding:15px;background:#eee">Card body text here</div>'), 'body', 'main'],
    ['Chrome rounded table', await chrome('<div style="border-radius:12px;overflow:hidden;padding:10px"><table><tr><td>Payment later</td></tr></table></div>'), 'later', 'today'],
    ['dashed stroke', await source('1 J 2 j 6 M [2 3] 1 d 0.5 w ' + line + '2 Tr (Pay later) Tj ET', false), 'later', 'today'],
    ['faded bold', await source('/A gs 0.6 w ' + line + '2 Tr (Pay later) Tj ET', false, true), 'later', 'today'],
    ['clip heading', await source('q BT /F 30 Tf 50 350 Td 7 Tr (MASK) Tj ET 0 0 1 rg 30 320 250 80 re f Q ' +
      line + '(Pay later) Tj ET', false), 'later', 'today'],
    ['bank rows', await source([0, 22.5, 45, 67.5].map((x, i) =>
      'q ' + (i ? '0 0 20 20 re W n ' : '') + 'BT /F 16 Tf ' + (50 + x) +
      ' 300 Td (Pay later) Tj 0 -30 Td (Other row) Tj ET Q ').join(''), false), 'later', 'today'],
    ['clip edge', await source('q 10 290 m 160 290 l 88 330 l 10 330 l h W n ' +
      line + '(Pay later) Tj ET Q', false), 'later', 'today', true],
    ['nonrectangular clip', await source('q 10 290 m 220 290 l 170 330 l 10 330 l h W n ' +
      line + '(Pay later) Tj ET Q', false), 'later', 'today'],
    ['thin space in bold label', await source(line + '1 Tr (Pay) Tj ET ' + line +
      '0 Tr (Pay) Tj /Span << /ActualText <FEFF2009> >> BDC ( ) Tj EMC (later) Tj ET', false), 'later', 'today'],
    ['opaque sheet', await source(line + '(Hidden) Tj ET 1 g 5 5 430 410 re f* 0 g ' +
      line + '(Pay later) Tj ET', false), 'later', 'today'],
    ['clipped copy', await source('q 0 0 20 20 re W* n ' + line + '(Hidden) Tj ET Q ' +
      line + '(Pay later) Tj ET', true), 'later', 'today'],
    ['native opacity fallback', await source('/Span << /ActualText (Alpha solid later) >> BDC ' + line +
      '/B gs (Alpha ) Tj /Solid gs (solid later) Tj ET EMC', false, true), 'later', 'today'],
    ['shorter stroke pass', await source(line + '1 Tr (Total amount) Tj ET ' + line +
      '0 Tr (Total amount due) Tj ET', false), 'amount', 'sum'],
    ['double strike', await source(line + '(Total amount due) Tj ET BT /F 16 Tf 50.3 300 Td (Total amount due) Tj ET', false), 'amount', 'sum'],
    ['Chromium stroke', await chrome('<h1 style="-webkit-text-stroke:1px red;color:#fc0">Stroked title here</h1>'), 'Stroked', 'Struck', true],
  ];
  await maker.close();
  for (const [label, bytes, from, to, blocked] of cases) await check('editor ' + label, async () => {
    const tab = await browser.newPage({ viewport: { width: 1250, height: 850 } });
    try {
      tab.setDefaultTimeout(15000);
      await tab.addInitScript(() => localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({
        autoDownload: false, keepLocalHistory: false, onboardingComplete: true,
      })));
      await tab.goto((process.env.PDF_CHEF_URL || 'http://127.0.0.1:4481') + '/edit');
      await tab.evaluate(() => window.addEventListener('pdfchef:output-ready', async e => {
        window.result = Array.from(new Uint8Array(await e.detail.blob.arrayBuffer()));
      }));
      await tab.locator('input[accept=".pdf"]').setInputFiles({ name: 'ink.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
      const block = tab.getByTestId('pdf-text-block').filter({ hasText: from }).first();
      await block.waitFor();
      const blocks = await tab.getByTestId('pdf-text-block').allTextContents();
      if (label === 'circle outside') assert.doesNotMatch(blocks.join(''), /Hide/);
      if (label === 'offset patch') assert.match(blocks.join(''), /Old/);
      const corrected = ['partial patch', 'kerned amount', 'exact amount', 'third of zero', 'touching next word'].includes(label);
      if (label === 'flush amount') assert.equal((await block.innerText()).trim(), 'Total 1275 rupees');
      if (label === 'longer amount') assert.equal((await block.innerText()).trim(), 'Total 15000upees');
      if (corrected) assert.equal((await block.innerText()).trim(), 'Total 1500 rupees');
      if (label === 'repeated cells' || label === 'price cells') {
        assert.equal(blocks.filter(text => text.includes(from)).length, 2);
        return;
      }
      if (label.endsWith('word rows')) assert.deepEqual(blocks, ['Payment is due', 'Pay later here']);
      if (label === 'weekday rows') assert.deepEqual(blocks, ['Mon 12 Jan', 'Tue 13 Jan']);
      if (['visible panel', 'clipped copy', 'opaque sheet', 'language layers'].includes(label)) {
        assert.doesNotMatch(blocks.join(''), /Hidden|Bitte|zahlen/);
      }
      if (label === 'Chrome cut line' || label === 'Chrome omitted tail') {
        assert.doesNotMatch(await block.innerText(), /Keep|hidden tail/);
        assert.ok(blocks.some(text => text.includes('Keep this line')));
      }
      if (label === 'Chrome adjacent cell') assert.equal((await block.innerText()).trim(), 'Other cell');
      if (label === 'white patch') assert.equal((await block.innerText()).trim(), 'Total 1500 rupees');
      if (label === 'bank rows') assert.equal(blocks.join('').split('later').length, 2);
      await block.click();
      await block.evaluate((el, word) => {
        const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        while (nodes.nextNode()) {
          const node = nodes.currentNode, start = node.textContent.indexOf(word);
          if (start < 0) continue;
          getSelection().setBaseAndExtent(node, start, node, start + word.length);
          return;
        }
        throw Error('word not found');
      }, from);
      await tab.keyboard.insertText(to);
      await tab.getByRole('button', { name: 'Done', exact: true }).click();
      if (label === 'changed form' || label === 'Acrobat form') {
        const fields = tab.getByTestId('pdf-form-field');
        await fields.and(tab.locator('[type=checkbox]')).evaluate(el => el.click());
        await fields.and(tab.locator('[type=radio]')).last().evaluate(el => el.click());
        await fields.and(tab.locator('[data-field-name=city]')).fill('Delhi');
      }
      const save = tab.getByRole('button', { name: /^Save/ }).first();
      await save.click();
      if (label.startsWith('signed')) {
        const notice = tab.getByText(/Digital signatures will no longer be valid/);
        await notice.waitFor();
        assert.equal(await tab.getByText(/Saving PDF edits locally/).count(), 0);
        assert.equal(await tab.evaluate(() => window.result), undefined);
        await tab.getByRole('button', { name: 'Cancel', exact: true }).click();
        await notice.waitFor({ state: 'hidden' });
        assert.equal(await tab.evaluate(() => window.result), undefined);
        await save.click();
        await tab.getByRole('button', { name: 'Save anyway', exact: true }).click();
      }
      await tab.waitForFunction(() => window.result || document.querySelector('[role=alert]'));
      const output = await tab.evaluate(() => window.result);
      const alerts = (await tab.getByRole('alert').allTextContents()).join(' ');
      if (blocked) {
        assert.match(alerts, /cannot be changed/i);
        return assert.ok(!output);
      }
      assert.ok(output, alerts);
      const before = await readLetters(bytes), after = await readLetters(output);
      const text = row => row.map(g => g.char).join('');
      if (label.endsWith('word rows') || label === 'weekday rows') {
        const saved = text(after);
        assert.ok(saved.includes(label.endsWith('word rows') ? 'Paymentisdue' : 'Tue13Jan'), saved);
        assert.ok(saved.includes(to), saved);
        return;
      }
      if (label === 'Chrome adjacent cell') {
        assert.equal(text(after), text(before).replace('Other', 'Next'));
        return;
      }
      if (label === 'Chrome omitted tail') {
        assert.ok(text(after).includes('Visiblebegin'));
        assert.equal(text(after).split('Keepthisline').length, 2);
        return;
      }
      if (label === 'white patch') {
        assert.ok(text(after).includes('Total1800rupees'));
        assert.ok(!text(after).includes('1500'));
        return;
      }
      if (label === 'flush amount') return assert.ok(text(after).includes('Total1275dollars'), text(after));
      if (label === 'longer amount') return assert.ok(text(after).includes('Sum15000upees'), text(after));
      if (corrected) {
        if (label === 'kerned amount') assert.ok(after.every(g => !g.spacing), JSON.stringify(after.map(g => g.spacing)));
        assert.ok(text(after).includes('Total1500dollars'));
        return;
      }
      if (label === 'single layer' || label === 'reversed layer') {
        const doc = await PDFDocument.load(Uint8Array.from(output));
        const content = doc.getPage(0).node.Contents();
        assert.ok(!(content instanceof PDFRawStream), 'Layered pages must keep the original stream and append the edit separately');
        const tail = decode(doc.context.lookup(content.asArray().at(-1)));
        assert.match(tail, /\/OC \/EN BDC[^]*EMC/);
        assert.equal(text(after), 'Paytoday');
        return;
      }
      if (label === 'visible panel' || label === 'circle outside' || label === 'offset patch') {
        assert.ok(text(after).includes('Paytoday'));
        return;
      }
      if (label === 'changed form' || label === 'Acrobat form') {
        const original = await widgets(bytes), saved = await widgets(output);
        assert.deepEqual(saved.map(w => w.field), original.map(w => w.field));
        for (const [i, w] of saved.entries()) {
          const old = original[i];
          if (w.field === 'city') {
            assert.notEqual(w.value, old.value);
            assert.notEqual(w.appearance, old.appearance);
          } else if (w.field === 'choice') assert.deepEqual(w, old);
          else {
            assert.notEqual(w.value, old.value);
            assert.notEqual(w.state, old.state);
            assert.equal(w.da, old.da);
            assert.deepEqual(w.appearance, old.appearance);
          }
        }
      }
      if (label === 'untouched form') {
        const original = await widgets(bytes);
        assert.equal(original.length, 5);
        assert.deepEqual(await widgets(output), original);
      }
      if (['clip heading', 'bank rows', 'language layers'].includes(label)) {
        await compareOutside(tab, bytes, output);
        const saved = text(after);
        if (label === 'language layers') {
          assert.ok(saved.includes('Bittezahlen'));
          const doc = await PDFDocument.load(Uint8Array.from(output));
          const tail = decode(doc.context.lookup(doc.getPage(0).node.Contents().asArray().at(-1)));
          assert.match(tail, /\/OC \/EN BDC[^]*EMC/);
        }
        if (label === 'bank rows') {
          assert.equal(saved.split('later').length, 4);
          assert.equal(saved.split('Otherrow').length, 5);
        }
        assert.equal(saved.split('today').length, 2);
        return;
      }
      if (label === 'dashed stroke') for (const g of after) {
        assert.equal(g.mode, 2);
        assert.equal(g.cap, 1);
        assert.equal(g.join, 2);
        assert.equal(g.miter, 6);
        assert.deepEqual(g.dash, [[2, 3], 1]);
      }
      if (label === 'faded bold') assert.ok(after.every(g => g.mode === 2 && g.alpha === 0.3 && g.strokeAlpha === 1));
      if (label === 'thin space in bold label') {
        before.splice(0, 3);
        assert.deepEqual(after.map(g => g.mode), [2, 2, 2, 0, 0, 0, 0, 0]);
      }
      if (label === 'shorter stroke pass' || label === 'double strike') {
        before.splice(0, before.length - 'Totalamountdue'.length);
        if (label === 'shorter stroke pass') assert.ok(after.slice(8).every(g => g.mode === 0));
        assert.ok(after.slice(0, 8).every(g => g.mode === 2 && Math.abs(g.width - (label === 'double strike' ? 0.3 : 1)) < 0.001));
      }
      if (label === 'spot fake bold') {
        const doc = await PDFDocument.load(Uint8Array.from(output));
        const stream = decode(doc.context.lookup(doc.getPage(0).node.Contents().asArray().at(-1)));
        assert.match(stream, /\/Spot CS\s+1 SCN/);
        assert.ok(after.every(g => g.mode === 2 && Math.abs(g.width - 0.4) < 0.001));
      }
      assert.equal(text(after), text(before).replace(from, to));
      const start = text(before).indexOf(from);
      assert.ok(start >= 0);
      before.splice(start, from.length, ...Array(to.length).fill(before[start]));
      // PDF.js drops a bare cs from the operator list. The PDF default
      // after /DeviceRGB cs is black, even after an explicit red.
      if (label === 'colour reset') before.forEach(g => { g.ink = '#000000'; });
      assert.deepEqual(after.map(g => g.ink), before.map(g => g.ink));
      if (label === 'fake bold') {
        assert.deepEqual(after.map(g => g.mode), before.map(g => g.mode));
        assert.ok(after.filter(g => g.mode === 2).every(g => Math.abs(g.width - 0.3) < 0.001));
      }
      if (label.includes('CMYK')) {
        const doc = await PDFDocument.load(Uint8Array.from(output));
        const streams = doc.getPage(0).node.Contents();
        if (label === 'CMYK redraw') assert.ok(streams.asArray);
        const stream = streams.asArray ? doc.context.lookup(streams.asArray().at(-1)) : streams;
        const cmyk = decode(stream).match(/([.\d]+) ([.\d]+) ([.\d]+) ([.\d]+) k/);
        assert.deepEqual(cmyk?.slice(1).map(v => Number(Number(v).toFixed(5))), [0.1, 0.5, 0, 0.2]);
      }
      after.forEach((g, i) => assert.ok(Math.abs(g.alpha - before[i].alpha) < 0.005, 'opacity at ' + i));
      if (label.includes('native') && label.includes('fallback')) {
        const pdf = await PDFDocument.load(Uint8Array.from(output));
        assert.match(pdf.getPage(0).node.Resources().toString(), /\/FX[EF]/);
      }
    } finally { await tab.close(); }
  });
}

const browser = await chromium.launch();
try {
  await editorChecks(browser);
  const page = await browser.newPage();
  await page.goto((process.env.PDF_CHEF_URL || 'http://127.0.0.1:4481') + '/edit');
  await check('reader and writer must agree on layer membership', async () => {
    const bytes = await source('BT /F 16 Tf 50 300 Td (Pay later) Tj ET', false);
    const refused = await page.evaluate(async data => {
      const { prepareStreamText } = await import('/services/pdfStreamText.ts');
      try {
        await prepareStreamText(Uint8Array.from(data), [{
          pageIndex: 0, pdfRect: [49, 294, 150, 318], sourceTexts: ['Pay later'],
          // Simulate a reader that classified an unmarked show as layered.
          capture: glyphs => { for (const glyph of glyphs) glyph.inLayer = true; },
        }]);
        return false;
      } catch (error) {
        if (!error.message.includes('serialized PDF')) throw error;
        return true;
      }
    }, bytes);
    assert.equal(refused, true);
  });
  const css = await browser.newPage();
  await css.setContent('<style>body{margin:0}span{display:inline-block;background:#dde6ff;border-radius:6px;width:200px;height:29px}</style><span>Status open</span>');
  const printed = await PDFDocument.load(await css.pdf({ printBackground: true }));
  await css.close();
  const path = decode(printed.getPage(0).node.Contents()).match(/[-.\d]+ [-.\d]+ m\n[^]*?\nf\b/)[0];
  assert.ok(path.includes(' c'));
  backgrounds.push(['Chromium button', 'q 1 0 0 1 44 292 cm ' + path + ' Q']);
  for (const print of [false, true]) {
    // A named plate or Lab ink itself requires the print path even without the extra resource.
    const kind = print ? 'print' : 'plain';
    for (const ink of inks) for (const inline of [false, true]) for (const opacity of [false, true]) {
      const data = await source('BT /F 18 Tf 50 300 Td /A gs ' + ink + ' (INK' + (inline ? ' ' : '') + ') Tj '
        + (inline ? '' : '0 -25 Td ') + '/B gs 1 0 0 rg (DUE) Tj 0 -25 Td (END) Tj ET', print, opacity);
      const colors = await samples(data, opacity);
      for (let edit = 0; edit < 3; edit++) await check([kind, ink, inline ? 'inline' : 'rows', opacity ? 'faded' : 'solid', edit].join(' '), async () => {
        const words = ['INK', 'DUE', 'END'];
        words[edit] = 'NEW';
        const out = await page.evaluate(async ({ data, colors, words, inline }) => {
          const { savePDFWithAnnotations } = await import('/services/pdfDocument.ts');
          const face = { family: 'Courier', bold: false, italic: false };
          const pieces = words.map((word, i) => ({ text: word + (inline && !i ? ' ' : ''), color: colors[i], face }));
          const rows = inline ? ['INK DUE', 'END'] : ['INK', 'DUE', 'END'];
          const runDeletions = rows.map((sourceText, i) => ({ sourceText,
            sourcePdfRect: [50, 300 - 25 * i, 50 + sourceText.length * 10.8, 318 - 25 * i] }));
          return Array.from(await savePDFWithAnnotations(new File([Uint8Array.from(data)], 'matrix.pdf'), [], {}, [{
            mode: 'reflow', pageIndex: 0, x: 50 / 460, y: 102 / 420, width: 0.7, height: 0.22, fontSize: 18, lineHeight: 25,
            runDeletions, align: 'left', color: '#000000', colorsSampled: true,
            lines: inline ? [pieces.slice(0, 2), [pieces[2]]] : pieces.map(piece => [piece]),
          }]));
        }, { data, colors, words, inline });
        const doc = await PDFDocument.load(Uint8Array.from(out));
        const node = doc.getPage(0).node;
        const added = decode(doc.context.lookup(node.Contents().asArray().at(-1)));
        const actual = [];
        let last = 0;
        for (const m of added.matchAll(/<([A-F\d]+)> Tj/g)) {
          const ops = added.slice(last, m.index).trim().replace(/\s+/g, ' ');
          const gs = ops.match(/\/(\S+) gs/)?.[1];
          const alpha = gs ? node.Resources().lookup(name('ExtGState')).lookup(name(gs)).lookup(name('ca')).asNumber() : 1;
          const fill = ops.match(/(?:\/\w+ cs )?(?:[-.\d]+ )+(?:rg|k|g|scn?)\b/g);
          actual.push([Buffer.from(m[1], 'hex').toString().trim(), fill, alpha]);
          last = m.index + m[0].length;
        }
        const expected = words.map((word, i) => [word, [i ? '1 0 0 rg' : ink], opacity ? (i ? 0.6 : 0.3) : 1]);
        assert.deepEqual(actual, expected, JSON.stringify(actual));
      });
    }
    const clear = async (content, word, rect) => page.evaluate(async ({ bytes, word, rect }) => {
      const { prepareStreamText } = await import('/services/pdfStreamText.ts');
      try {
        const result = await prepareStreamText(Uint8Array.from(bytes), [{ pageIndex: 0, pdfRect: rect, sourceTexts: [word] }]);
        await result.verifyOutput(result.bytes, []);
        return true;
      } catch (e) {
        if (!e.message.includes('serialized PDF')) throw e;
        return false;
      }
    }, { bytes: await source(content, print), word, rect });
    await check(kind + ' invisible and clipped spacers', async () => {
      assert.equal(await clear('BT /F 16 Tf 50 300 Td (Pay later) Tj ET ' +
        'BT /F 10 Tf 3 Tr 52 300 Td ( ) Tj ET q 68 290 4 30 re W n BT /F 20 Tf 0 Tr 68 300 Td ( ) Tj ET Q',
        'Pay later', [49, 294, 150, 318]), true);
    });
    // In both cases the base alone spells OLD. Without the specific
    // guard, a text-only proof could accept the leftover second pass.
    for (const checked of [true, false]) await check(kind + (checked ? ' incomplete duplicate' : ' unchecked copy'), async () => {
      const bytes = await source('BT /F 20 Tf 50 200 Td (OLD) Tj ET BT /F 20 Tf 50.3 200 Td (OLD) Tj ET', print);
      const reason = await page.evaluate(async ({ bytes, checked }) => {
        const { prepareStreamText } = await import('/services/pdfStreamText.ts');
        const warn = console.warn;
        let reason;
        console.warn = (message, error) => { if (message === 'Stream text edit refused') reason = error.message; };
        try {
          await prepareStreamText(Uint8Array.from(bytes), [{ pageIndex: 0, pdfRect: [49, 190, checked ? 80.15 : 90, 220],
            sourceTexts: ['OLD'], verifiedRedraw: checked }]);
        } catch { return reason; }
        finally { console.warn = warn; }
      }, { bytes, checked });
      assert.equal(reason, checked ? 'Incomplete duplicate' : 'Ambiguous or clipping glyph');
    });
    for (const [label, path] of backgrounds) await check(kind + ' ' + label, async () => {
      assert.equal(await clear('1 1 0.6 rg ' + path + ' BT /F 18 Tf 0 g 56 300 Td (Status open) Tj 0 -100 Td (KEEP) Tj ET',
        'Status open', [55, 294, 175, 318]), true);
    });
    const compare = (label, content, word = 'OLD', rect = [49.8, 192, 86.1, 220]) => check(kind + ' ' + label, async () => {
      assert.equal(await clear(content, word, rect), false);
    });
    const glyph = (x) => `${x} 201 m ${x + 9} 201 l ${x + 9} 204 l ${x + 3} 204 l ${x + 3} 213 l ${x} 213 l h `;
    const outline = [50, 62, 74].map(glyph).join('') + 'S ';
    await compare('p2-outline-one-path', '0 0 1 RG ' + outline + 'BT /F 20 Tf 50 200 Td (OLD) Tj 0 -60 Td (KEEP) Tj ET');
    // A proportional O puts the centre of the following L just beyond its outline.
    await compare('offset outline centres', '0 0 1 RG ' + [47, 59, 71].map(glyph).join('') +
      'S BT /F 20 Tf 50.3 200 Td (OLD) Tj 0 -60 Td (KEEP) Tj ET');
    const wide = [50, 62, 74, 86, 98].map(glyph).join('') + 'S ';
    await compare('p2-outline-word-path', '0 0 1 RG ' + wide + 'BT /F 20 Tf 50 200 Td (OLDER) Tj 0 -60 Td (KEEP) Tj ET', 'OLDER', [49.8, 192, 110.2, 220]);
    const each = [50, 62, 74].map(x => glyph(x) + 'S ').join('');
    await compare('p2-outline-per-letter', '0 0 1 RG ' + each + 'BT /F 20 Tf 50 200 Td (OLD) Tj 0 -60 Td (KEEP) Tj ET');
    const big = (x) => `${x} 191 m ${x + 11} 191 l ${x + 11} 195 l ${x + 4} 195 l ${x + 4} 221 l ${x} 221 l h `;
    const tail = 'BT /F 20 Tf 0 g 50 200 Td (OLD) Tj 0 -60 Td (KEEP) Tj ET';
    await compare('p8-filled-one-path-before', '0 0 1 rg ' + [50, 62, 74].map(glyph).join('') + 'f ' + tail);
    await compare('p8-filled-per-letter-before', '0 0 1 rg ' + [50, 62, 74].map(x => glyph(x) + 'f ').join('') + tail);
    await compare('p8-filled-one-path-after', tail + ' 0 0 1 rg ' + [50, 62, 74].map(glyph).join('') + 'f');
    // A larger filled copy (a glow or shadow) whose box surrounds the cleared area.
    await compare('p8-filled-larger-copy-before', '0.7 g ' + [48, 62, 77].map(big).join('') + 'f ' + tail);
    await compare('p8-fillstroke-larger-copy-before', '0.7 g ' + [48, 62, 77].map(big).join('') + 'B ' + tail);
    // The same larger copy inside q/Q with a matrix.
    await compare('p8-filled-larger-copy-cm', 'q 1 0 0 1 -2 0 cm 0.7 g ' + [50, 64, 79].map(big).join('') + 'f Q ' + tail);
  }
} finally { await browser.close(); }
console.log(total - failed, 'passed,', failed, 'failed');
assert.equal(failed, 0);
