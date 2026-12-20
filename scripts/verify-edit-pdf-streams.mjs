/** Run against the dev server. Exercise the actual remover with independent PDF.js readback. */
import { strict as assert } from 'node:assert';
import { chromium } from 'playwright';
import { PDFDocument, PDFName, StandardFonts, decodePDFRawStream, PDFRawStream } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto((process.env.PDF_CHEF_URL || 'http://127.0.0.1:4481') + '/edit');
  const run = async (content, texts, { form = false, rejected = false, repeat = false, type3 = false } = {}) => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Courier);
    const resources = doc.context.obj({ Font: { F: font.ref } });
    if (type3) {
      const proc = doc.context.register(doc.context.flateStream('500 0 0 0 400 400 d1 0 0 400 400 re f'));
      resources.lookup(PDFName.of('Font')).set(PDFName.of('T'), doc.context.obj({
        Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 500, 500], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
        CharProcs: { a: proc }, Encoding: { Type: 'Encoding', Differences: [97, PDFName.of('a')] },
        FirstChar: 97, LastChar: 97, Widths: [500],
      }));
    }
    const make = source => doc.context.register(doc.context.flateStream(source));
    if (form) {
      const ref = doc.context.register(doc.context.flateStream(content, {
        Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 300], Resources: resources,
      }));
      for (let i = 0; i < 2; i++) {
        const p = doc.addPage([300, 300]);
        p.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { X: ref } }));
        p.node.set(PDFName.of('Contents'), make('/X Do q 1 0 0 1 0 -90 cm /X Do Q'));
      }
    } else {
      const p = doc.addPage([300, 300]);
      p.node.set(PDFName.of('Resources'), resources);
      p.node.set(PDFName.of('Contents'), doc.context.obj(content.split('|').map(make)));
    }
    const output = await page.evaluate(async ({ bytes, repeat }) => {
      const { prepareStreamText } = await import('/services/pdfStreamText.ts');
      const area = { pageIndex: 0, pdfRect: [49.8, 192, 86.1, 220], sourceTexts: ['OLD'] };
      try {
        const result = await prepareStreamText(Uint8Array.from(bytes), repeat ? [area, area] : [area]);
        await result.verifyOutput(result.bytes, []);
        return Array.from(result.bytes);
      } catch (e) {
        if (!e.message.includes('serialized PDF')) throw e;
        return null;
      }
    }, { bytes: Array.from(await doc.save()), repeat });
    if (rejected) return assert.equal(output, null);
    assert.ok(output, 'removal was refused: ' + content);
    const read = pdfjs.getDocument({ data: Uint8Array.from(output), verbosity: 0 });
    try {
      const copy = await read.promise;
      for (const [i, expected] of texts.entries()) {
        const items = (await (await copy.getPage(i + 1)).getTextContent()).items;
        assert.equal(items.map(item => item.str).join('').replace(/\s/g, ''), expected);
        if (!form) assert.ok(Math.abs(items.find(item => item.str.includes('KEEP')).transform[4] - 86) < 0.01);
      }
    } finally { await read.destroy(); }
    if (!form) {
      const copy = await PDFDocument.load(Uint8Array.from(output));
      for (const [, obj] of copy.context.enumerateIndirectObjects()) if (obj instanceof PDFRawStream) {
        assert.ok(!Buffer.from(decodePDFRawStream(obj).decode()).includes('OLD'), 'old stream survived');
      }
    }
  };
  const start = 'BT /F 20 Tf 50 200 Td ';
  await run(start + '(OLDKEEP) Tj 400 0 Td (SLUG) Tj ET', ['KEEP']);
  await run(start + '(OLDKEEP) Tj /T 10 Tf 0 -50 Td (a) Tj ET', ['KEEPa'], { type3: true });
  await run('q 8 0 0 8 250 250 cm BI /IM true /W 8 /H 1 /D [1 0] ID \xaa EI Q ' + start + '(OLDKEEP) Tj ET', ['KEEP']);
  const outline = [50, 62, 74, 86, 98].map(x =>
    `${x} 201 m ${x + 9} 201 l ${x + 9} 204 l ${x + 3} 204 l ${x + 3} 213 l ${x} 213 l h `).join('');
  await run(outline + 'S ' + start + '(OLDKEEP) Tj ET', [], { rejected: true });
  await run(start + '|(OLDKEEP) Tj ET', ['KEEP']);
  await run(start + '[(O) 20 (L) -20 (DKEEP)] TJ ET', ['KEEP']);
  await run('BT /F 20 Tf 20 TL 1 0 0 1 50 220 Tm (OLDKEEP) \' ET', ['KEEP']);
  await run('BT /F 20 Tf 20 TL 1 0 0 1 50 220 Tm 0 0 (OLDKEEP) " ET', ['KEEP']);
  await run(start + '(OLDKEEP) Tj ET', ['KEEPOLDKEEP', 'OLDKEEPOLDKEEP'], { form: true });
  await run('52 201 m 50 205 50 214 56 214 c 62 214 62 201 56 201 c 55 200 53 201 52 201 c h S '
    + start + '(OLDKEEP) Tj ET', [], { rejected: true });
  await run('Q ' + start + '(OLDKEEP) Tj ET', ['KEEP']);
  const glow = [48, 62, 77].map(x => `${x} 191 m ${x + 11} 191 l ${x + 11} 195 l ${x + 4} 195 l ${x + 4} 221 l ${x} 221 l h`).join(' ');
  await run('0.7 g ' + glow + ' f ' + start + '(OLDKEEP) Tj ET', [], { rejected: true });
  for (const mode of [4, 5, 6, 7]) await run(start + mode + ' Tr (OLDKEEP) Tj ET', [], { rejected: true });
  await run(start + '(OLDKEEP) Tj ET', [], { rejected: true, repeat: true });
  await run('/Span << /ActualText (OLDKEEP) >> BDC ' + start + '(OLDKEEP) Tj ET EMC', [], { rejected: true });
  // Two suffix deletions on unevenly kerned text. Each surviving character must
  // keep its own origin. Measuring the entire word would miss internal movement.
  for (const [prefix, suffix] of [['Seguro de Hogar', ' Premium'], ['CONDIÇÕES GERAIS', ' - 002']]) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const p = doc.addPage([400, 300]);
    p.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F: font.ref } }));
    const parts = [...prefix + suffix].map((c, i) => font.encodeText(c) + ' ' + (i % 2 ? 71 : -32));
    const stream = 'BT /F 18 Tf 50 200 Td [' + parts.join(' ') + '] TJ ET';
    p.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(stream)));
    await page.evaluate(async ({ bytes, prefix, suffix, OPS }) => {
      const { prepareStreamText } = await import('/services/pdfStreamText.ts');
      const { readPageDrawing } = await import('/services/pdfTextBlocks.ts');
      const { loadDisposablePDFDocument } = await import('/services/pdfBrowser.ts');
      const read = async data => {
        const pdf = await loadDisposablePDFDocument(new File([data], 'test.pdf'));
        try {
          const sheet = await pdf.getPage(1);
          return readPageDrawing(await sheet.getOperatorList(), OPS).glyphs;
        } finally { await pdf.destroy(); }
      };
      const input = Uint8Array.from(bytes);
      const original = await read(input);
      const result = await prepareStreamText(input, [{ pageIndex: 0, pdfRect: [45, 190, 360, 221], sourceTexts: [prefix + suffix], prefix }]);
      await result.verifyOutput(result.bytes, []);
      const after = await read(result.bytes);
      if (after.map(g => g.unicode).join('') !== prefix ||
        after.some((g, i) => Math.hypot(g.x0 - original[i].x0, g.y0 - original[i].y0) > 0.1)) throw Error('Prefix moved: ' + prefix);
    }, { bytes: Array.from(await doc.save()), prefix, suffix, OPS: pdfjs.OPS });
  }
  // Check the complete writer, including the final, independently reloaded
  // streams. A rectangle above the text must follow the paragraph check.
  for (const [text, ink, rotation] of [['Due now 45', '0 g', 0], ['नमस्ते भारत', '0 g', 0],
    ['Due much later 45', '0.1 0.2 0.3 0.4 k', 90], ['Due 65', '0.2 0.3 0.4 rg', 0]]) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const sheet = doc.addPage([400, 300]);
    sheet.node.set(PDFName.of('Rotate'), doc.context.obj(rotation));
    sheet.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F: font.ref },
      ColorSpace: { LabTest: [PDFName.of('Lab'), { WhitePoint: [0.9505, 1, 1.089] }] } }));
    sheet.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(
      `${ink} /P << /MCID 7 >> BDC BT /F 18 Tf 50 180 Td (Due 45) Tj ET EMC BT /F 18 Tf 50 120 Td (Keep me) Tj ET`)));
    const bytes = await page.evaluate(async ({ data, text, rotation }) => {
      const { savePDFWithAnnotations } = await import('/services/pdfDocument.ts');
      const { checkStreamText } = await import('/services/pdfStreamText.ts');
      const { loadEditablePDFDocument } = await import('/services/pdfBrowser.ts');
      const file = new File([Uint8Array.from(data)], 'tagged.pdf');
      const reader = await loadEditablePDFDocument(file);
      try {
        for (let i = 0; i < 2; i++) await checkStreamText(file, reader, [{ pageIndex: 0, pdfRect: [49, 174, 109, 198], sourceTexts: ['Due 45'] }]);
      } finally { await reader.destroy(); }
      const hindi = text.includes('भारत');
      if (hindi) await (await import('/services/pdfDevanagari.ts')).loadDevanagariFonts();
      return Array.from(await savePDFWithAnnotations(file,
        [{ type: 'rectangle', pageIndex: 0, x: 0.6, y: 0.7, width: 0.2, height: 0.1, color: '#0000ff' }], {}, [{
          mode: 'reflow', pageIndex: 0, x: 50 / (rotation ? 300 : 400), y: 102 / (rotation ? 400 : 300),
          width: 0.6, height: 0.08, fontSize: 18, lineHeight: 21, lineOrigins: [{ x: 0, y: 18 }],
          runDeletions: [{ sourceText: 'Due 45', sourcePdfRect: [50, 180, 108, 198] }],
          script: hindi ? 'devanagari' : undefined, backgroundFlat: true, align: 'left', color: '#010101', colorsSampled: true,
          lines: [[{ text, face: { family: hindi ? 'MuktaRegular' : 'Helvetica', bold: false, italic: false } }]],
        }]));
    }, { data: Array.from(await doc.save()), text, rotation });
    const copy = await PDFDocument.load(Uint8Array.from(bytes));
    const content = copy.getPage(0).node.Contents().asArray().map(ref =>
      Buffer.from(decodePDFRawStream(copy.context.lookup(ref)).decode()).toString('latin1')).join('\n');
    assert.equal(content.match(/\/MCID 7\b/g)?.length, 1);
    const tag = content.slice(content.indexOf('/MCID 7'));
    assert.match(tag, /BDC[\s\S]*?T[jJ][\s\S]*?EMC/);
    if (rotation || text.startsWith('Due')) assert.ok(tag.includes(ink), tag);
    assert.ok(tag.indexOf(' RG') > tag.indexOf('EMC'), tag);
    const job = pdfjs.getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
    try {
      const items = (await (await (await job.promise).getPage(1)).getTextContent()).items;
      assert.equal(items.map(i => i.str).join('').replace(/\s/g, ''), ('Keep me' + text).replace(/\s/g, ''));
    } finally { await job.destroy(); }
    console.log('PASS tagged redraw with rectangle', text, ink, rotation);
  }
  // Reopen the writer's output. Matching the sampled RGB on screen would
  // miss a conversion of a named spot ink or the loss of an opacity state.
  for (const spot of [true, false]) {
    const doc = await PDFDocument.create();
    const p = doc.addPage([460, 420]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const colorSpace = spot ? [PDFName.of('Separation'), PDFName.of('Red'), PDFName.of('DeviceCMYK'),
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 1, 1, 0], N: 1 }]
      : [PDFName.of('Lab'), { WhitePoint: [0.9505, 1, 1.089] }];
    p.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F: font.ref }, ColorSpace: { CS0: colorSpace },
      ExtGState: { Faint: { ca: 0.3 } } }));
    const first = spot ? '0 g' : '1 0 0 rg';
    const second = spot ? '/CS0 cs 1 scn' : '/DeviceRGB cs 0 0 1 sc';
    p.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(
      `/P << /MCID 1 >> BDC BT /F 18 Tf 50 300 Td ${first} (Total due ) Tj ${second} (URGENT) Tj ET EMC
       /P << /MCID 2 >> BDC /Faint gs BT /F 18 Tf 50 275 Td 0 g (Faint) Tj ET EMC`)));
    const saved = await page.evaluate(async data => {
      const { savePDFWithAnnotations } = await import('/services/pdfDocument.ts');
      const file = new File([Uint8Array.from(data)], 'inks.pdf');
      const piece = (text, color) => ({ text, color, face: { family: 'Helvetica', bold: false, italic: false } });
      return Array.from(await savePDFWithAnnotations(file, [], {}, [{
        mode: 'reflow', pageIndex: 0, x: 50 / 460, y: 102 / 420, width: 0.7, height: 0.15, fontSize: 18, lineHeight: 25,
        runDeletions: [{ sourceText: 'Total due URGENT', sourcePdfRect: [50, 300, 235, 318] },
          { sourceText: 'Faint', sourcePdfRect: [50, 275, 100, 293] }],
        backgroundFlat: true, align: 'left', color: '#000000', colorsSampled: true,
        lines: [[piece('Total now due ', '#020202'), piece('URGENT', '#0505fa')], [piece('Faint', '#bbbbbb')]],
      }]));
    }, Array.from(await doc.save()));
    const copy = await PDFDocument.load(Uint8Array.from(saved));
    const node = copy.getPage(0).node;
    const streams = node.Contents().asArray().map(ref =>
      Buffer.from(decodePDFRawStream(copy.context.lookup(ref)).decode()).toString('latin1')).join('\n');
    assert.equal(streams.match(/\/MCID 1\b/g)?.length, 1);
    assert.equal(streams.match(/\/MCID 2\b/g)?.length, 1);
    const added = streams.slice(streams.lastIndexOf('/MCID 1'));
    assert.match(added, spot ? /\/CS0 cs\s+1 scn[^]*?<555247454E54> Tj/ : /\/DeviceRGB cs\s+0 0 1 sc[^]*?<555247454E54> Tj/);
    const state = added.match(/\/(GS-\d+) gs/)[1];
    assert.equal(node.Resources().lookup(PDFName.of('ExtGState')).lookup(PDFName.of(state)).lookup(PDFName.of('ca')).asNumber(), 0.3);
    console.log('PASS two row tags, opacity and mixed inks', second);
  }
  // The native remover can report more than one source colour with the
  // same opacity. Samples already include that opacity. A chosen colour
  // must also stay opaque, even if it equals one of the originals.
  for (const scenario of ['sample', 'mixed', 'chosen', 'plate', 'shaped', 'retry']) {
    const doc = await PDFDocument.create();
    const p = doc.addPage([460, 420]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const plate = scenario === 'plate';
    const retry = scenario === 'retry';
    const spaces = plate || scenario === 'shaped' ? { Ink: [PDFName.of('Separation'), PDFName.of('Red'), PDFName.of('DeviceRGB'),
      { FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [1, 0, 0], N: 1 }] } : {};
    p.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F: font.ref }, ColorSpace: spaces,
      ExtGState: { Faint: { ca: 0.3 } } }));
    const first = plate ? '/Ink cs 1 scn' : '0 g';
    const second = plate ? first : '1 0 0 rg';
    p.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(
      'BT /F 14 Tf 50 100 Td (Keep) Tj ET q /Faint gs BT /F 18 Tf 50 300 Td ' + first + ' (First) Tj '
      + (retry ? '' : '0 -25 Td ' + second + ' (Second) Tj ') + 'ET Q')));
    const refused = [];
    const listen = message => { if (message.text().includes('Stream text edit refused')) refused.push(message.text()); };
    page.on('console', listen);
    const output = await page.evaluate(async ({ data, scenario, retry }) => {
      const { savePDFWithAnnotations } = await import('/services/pdfDocument.ts');
      // A strongly sloping baseline rises beyond the axis-aligned pixel
      // proof. The ordinary page can still be saved and checked by PDFium.
      const face = { family: 'Helvetica', bold: false, italic: false, ...(retry ? { tracking: 0.01, skew: 0.3 } : {}) };
      const lines = [[{ text: 'New wording', color: scenario === 'chosen' ? '#000000' : '#b2b2b2', face }],
        [{ text: 'More words', color: scenario === 'chosen' ? '#000000' : scenario === 'sample' ? '#b2b2b2' : '#ffb2b2', face }]];
      const shaped = scenario === 'shaped';
      if (shaped) {
        await (await import('/services/pdfDevanagari.ts')).loadDevanagariFonts();
        face.family = 'MuktaRegular';
        lines[0][0].text = 'नमस्ते';
        lines[1][0].text = 'भारत';
      }
      const runDeletions = [{ sourceText: 'First', sourcePdfRect: [50, 300, 86, 318] },
        { sourceText: 'Second', sourcePdfRect: [50, 275, 112, 293] }];
      return Array.from(await savePDFWithAnnotations(new File([Uint8Array.from(data)], 'case.pdf'), [], {}, [{
        mode: 'reflow', pageIndex: 0, x: 50 / 460, y: 102 / 420, width: 0.7, height: 0.15, fontSize: 18, lineHeight: 25,
        runDeletions: runDeletions.slice(0, retry ? 1 : 2), keepSpacing: retry, script: shaped ? 'devanagari' : undefined, align: 'left', color: '#000000',
        colorsSampled: scenario !== 'chosen', lines: lines.slice(0, retry ? 1 : 2),
      }]));
    }, { data: Array.from(await doc.save()), scenario, retry });
    page.off('console', listen);
    const copy = await PDFDocument.load(Uint8Array.from(output));
    const content = copy.getPage(0).node.Contents().asArray().map(ref =>
      Buffer.from(decodePDFRawStream(copy.context.lookup(ref)).decode()).toString('latin1'));
    const added = content.at(-1);
    if (scenario !== 'shaped') assert.match(added, /<4E657720776F7264696E67> Tj/);
    if (retry) {
      assert.equal(refused.length, 1);
      assert.match(refused[0], /Pixel changed outside edit/);
      assert.match(content.join(' '), /\/FXF\d/);
      const job = pdfjs.getDocument({ data: Uint8Array.from(output), verbosity: 0 });
      try {
        const { items } = await (await (await job.promise).getPage(1)).getTextContent();
        const item = items.find(item => item.str === 'New wording');
        assert.ok(item && Math.abs(item.transform[4] - 50) < 0.1 && Math.abs(item.transform[5] - 300) < 0.1);
      } finally { await job.destroy(); }
    } else if (plate || scenario === 'shaped' || scenario === 'mixed') {
      if (scenario === 'shaped') assert.equal(added.match(/\brg\b/g)?.length, 1);
      if (!plate) {
        assert.match(added, /0 g\s/);
        assert.match(added, /1 0 0 rg/);
      } else assert.equal(added.match(/\/Ink cs\s+1 scn/g)?.length, 2);
      const states = added.match(/\/GS-\d+ gs/g) ?? [];
      assert.equal(states.length, 2);
      assert.equal(new Set(states).size, 1);
    } else {
      assert.doesNotMatch(added, / gs\b/);
      assert.match(added, scenario === 'chosen' ? /0 0 0 rg/ : /0\.698\d+ 0\.698\d+ 0\.698\d+ rg/);
    }
    console.log('PASS redraw', scenario);
  }

  // Go through the actual editor on a normal RGB page. The last word is
  // positioned with Td, so there is no literal space between the two shows.
  for (const scenario of ['rgb', 'tagged', 'middle', 'middle-rgb', 'highlight']) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const p = doc.addPage([460, 420]);
    const spaces = scenario.endsWith('rgb') ? {} : { Spot: [PDFName.of('Separation'), PDFName.of('TestInk'), PDFName.of('DeviceRGB'),
      { FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [0, 0, 0], N: 1 }] };
    p.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F: font.ref }, ColorSpace: spaces }));
    const tj = text => '[' + [...text].map((c, i) => font.encodeText(c) + ' ' + (i % 2 ? 71 : -32)).join(' ') + '] TJ';
    const title = 'Seguro de Hogar';
    const next = scenario === 'highlight' ? 'Seguro de Hogar Premium' : scenario.startsWith('middle') ? 'Seguro en Hogar' : title;
    const stream = scenario === 'highlight' ? '1 1 0 rg 48 295 144 22 re f 0 g BT /F 18 Tf 50 300 Td (Seguro de Hogar) Tj ET'
      : scenario.startsWith('middle') ? (scenario === 'middle' ? '/Spot cs 0.6 scn ' : '0 0 0 rg ') + 'BT /F 18 Tf 50 300 Td ' + tj(title) + ' ET'
      : scenario === 'tagged' ? '/Span << /MCID 0 >> BDC BT /F 18 Tf 50 300 Td (Seguro de Hogar) Tj ET EMC '
        + '/Span << /MCID 1 >> BDC BT /F 18 Tf 181 300 Td ( Premium) Tj ET EMC'
        : 'BT /F 18 Tf 50 300 Td ' + tj(title) + ' 138 0 Td ' + tj('Premium') + ' ET';
    p.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(stream +
      '\nBT /F 12 Tf 50 200 Td (Another line of body text) Tj ET')));
    const bytes = await doc.save();
    const tab = await browser.newPage({ viewport: { width: 1250, height: 850 } });
    tab.setDefaultTimeout(15000);
    await tab.addInitScript(() => localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({
      autoDownload: false, keepLocalHistory: false, onboardingComplete: true,
    })));
    await tab.goto((process.env.PDF_CHEF_URL || 'http://127.0.0.1:4481') + '/edit');
    await tab.locator('input[accept=".pdf"]').setInputFiles({ name: 'title.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
    await tab.evaluate(() => window.addEventListener('pdfchef:output-ready', async e => {
      window.result = Array.from(new Uint8Array(await e.detail.blob.arrayBuffer()));
    }));
    const block = tab.getByTestId('pdf-text-block').filter({ hasText: 'Seguro' });
    await block.click();
    await block.evaluate(el => getSelection().selectAllChildren(el));
    await tab.keyboard.insertText(next);
    await tab.getByRole('button', { name: 'Done', exact: true }).click();
    await tab.getByRole('button', { name: /^Save/ }).first().click();
    await tab.waitForFunction(() => window.result || document.querySelector('[role=alert]'));
    const output = await tab.evaluate(() => window.result);
    assert.ok(output, (await tab.getByRole('alert').allTextContents()).join(' '));
    const copy = await PDFDocument.load(Uint8Array.from(output));
    const content = copy.getPage(0).node.Contents().asArray().map(ref =>
      Buffer.from(decodePDFRawStream(copy.context.lookup(ref)).decode()).toString('latin1')).join('\n');
    assert.ok(!content.includes('Premium'));
    if (scenario === 'highlight') {
      assert.ok((content.match(/1 1 0 rg/g) ?? []).length >= 2, content);
      assert.match(content, /<53656775726F20646520486F676172205072656D69756D> Tj/);
    }
    if (scenario === 'tagged') assert.deepEqual(content.match(/\/MCID \d/g), ['/MCID 0', '/MCID 1']);
    if (scenario === 'middle') assert.equal(content.match(/\/Spot cs\s+0.6 scn/g)?.length, 2, content);
    await page.evaluate(async ({ input, output, OPS, next, scenario }) => {
      const { readPageDrawing } = await import('/services/pdfTextBlocks.ts');
      const { loadDisposablePDFDocument } = await import('/services/pdfBrowser.ts');
      const titleGlyphs = async data => {
        const pdf = await loadDisposablePDFDocument(new File([Uint8Array.from(data)], 'test.pdf'));
        try {
          const sheet = await pdf.getPage(1);
          return readPageDrawing(await sheet.getOperatorList(), OPS).glyphs.filter(g => Math.abs(g.y0 - 300) < 1);
        } finally { await pdf.destroy(); }
      };
      const before = await titleGlyphs(input), after = await titleGlyphs(output);
      if (after.map(g => g.unicode).join('') !== next) throw Error('Wrong title');
      for (let i = 0; i < Math.min(after.length, before.length); i++) {
        if (scenario.startsWith('middle') && i >= 7 && i <= 9) continue;
        const j = scenario.startsWith('middle') && i > 9 ? 10 : 0;
        const shift = g => g[i].x0 - (j ? g[j].x0 : 0);
        if (Math.abs(shift(after) - shift(before)) > 0.1) throw Error('Spacing changed at ' + i);
      }
    }, { input: Array.from(bytes), output, OPS: pdfjs.OPS, next, scenario });
    console.log('PASS editor title', scenario);
    await tab.close();
  }
  {
    // A link on page one must not force an unrelated ordinary redraw through
    // the stream parser. That parser rejects /ActualText on page three.
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const source = doc.addPage([400, 300]);
    source.drawText('Due 45', { font, x: 50, y: 180, size: 18 });
    doc.addPage([400, 300]);
    const last = doc.addPage([400, 300]);
    last.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F: font.ref } }));
    last.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(
      '/Span << /ActualText (Due 45) >> BDC BT /F 18 Tf 50 180 Td (Due 45) Tj ET EMC')));
    const output = await page.evaluate(async data => {
      const { savePDFWithAnnotations } = await import('/services/pdfDocument.ts');
      const file = new File([Uint8Array.from(data)], 'mixed.pdf');
      const row = text => [{ text, face: { family: 'Helvetica', bold: false, italic: false } }];
      const base = { mode: 'reflow', x: 0.125, y: 0.34, width: 0.5, height: 0.08, fontSize: 18, lineHeight: 21,
        runDeletions: [{ sourceText: 'Due 45', sourcePdfRect: [50, 180, 108, 198] }],
        backgroundFlat: true, align: 'left', color: '#000000' };
      return Array.from(await savePDFWithAnnotations(file, [], {}, [
        { ...base, pageIndex: 0, lines: [row('First'), row('Continuation')],
          linked: { pageIndex: 1, left: 50, top: 100, firstLine: 1, offsetY: -21 } },
        { ...base, pageIndex: 2, lines: [row('Other')] },
      ]));
    }, Array.from(await doc.save()));
    const job = pdfjs.getDocument({ data: Uint8Array.from(output), verbosity: 0 });
    try {
      const copy = await job.promise;
      for (const [i, word] of ['First', 'Continuation', 'Other'].entries()) {
        const items = (await (await copy.getPage(i + 1)).getTextContent()).items;
        assert.equal(items.map(item => item.str).join('').trim(), word);
      }
    } finally { await job.destroy(); }
    console.log('PASS linked flow and independent native clearance');
  }
  {
    const doc = await PDFDocument.create();
    for (const N of [1, 3, 4]) {
      const sheet = doc.addPage();
      const profile = doc.context.register(doc.context.flateStream(new Uint8Array(128), { N }));
      sheet.node.set(PDFName.of('Resources'), doc.context.obj({ ColorSpace: { CS: [PDFName.of('ICCBased'), profile] } }));
    }
    const flagged = await page.evaluate(async data => {
      const { printColourPages } = await import('/services/pdfStreamText.ts');
      return [...await printColourPages(Uint8Array.from(data), [0, 1, 2])];
    }, Array.from(await doc.save()));
    assert.deepEqual(flagged, [0]);
    console.log('PASS RGB and CMYK profiles use the ordered native colour check');
  }
  console.log('PASS multipart Flate, partial Tj/TJ, both quote operators, shared forms, outlines, clipping, duplicate target and ActualText');
} finally { await browser.close(); }
