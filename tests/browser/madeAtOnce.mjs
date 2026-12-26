// Tools make several pages, slides or pictures at once. Each must still land in its own place: every
// page here carries a red mark further to the right than the page before, and nothing else differs.
// Runs in Chromium and in WebKit, which make pictures in different ways. Needs the dev server (it
// loads the source modules).
//   PDF_CHEF_URL=http://127.0.0.1:4195 [ENGINE=webkit] node tests/browser/madeAtOnce.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { deflateSync, inflateSync } from 'node:zlib';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import * as playwright from 'playwright';
import { closeEditor, ensureFixtures, fixtureFiles, newContext, openSlot } from '../../scripts/lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL ?? 'http://127.0.0.1:4195';
const PAGES = 14;
const place = (index) => 0.1 + index * 0.06;
const all = Array.from({ length: PAGES }, (_, index) => index);

/** One PDF page per place given; null is a page with nothing on it. */
const markedPdf = async (places, { size = [600, 400], text = false, last = size } = {}) => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const [index, at] of places.entries()) {
    const page = pdf.addPage(index === places.length - 1 ? last : size);
    if (at === null) continue;
    page.drawRectangle({ x: place(at) * size[0] - 9, y: 12, width: 18, height: 18, color: rgb(1, 0, 0) });
    if (text) page.drawText(`Page number ${at}`, { x: 60, y: 200, size: 24, font, color: rgb(at / 20, 0.2, 0.6) });
  }
  return Buffer.from(await pdf.save());
};

const markedSlides = async (places) => {
  const zip = await JSZip.loadAsync(await readFile(fixtureFiles.pptx));
  const edit = async (path, change) => zip.file(path, change(await zip.file(path).async('string')));
  const slide = await zip.file('ppt/slides/slide1.xml').async('string');
  const links = await zip.file('ppt/slides/_rels/slide1.xml.rels').async('string');
  const box = (at) => `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Mark"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(place(at) * 9144000 - 130000)}" y="4700000"/><a:ext cx="260000" cy="260000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr></p:sp>`;
  const numbers = places.map((_, index) => index + 1);
  places.forEach((at, index) => {
    zip.file(`ppt/slides/slide${index + 1}.xml`, slide.replace('</p:spTree>', `${box(at)}</p:spTree>`));
    zip.file(`ppt/slides/_rels/slide${index + 1}.xml.rels`, links);
  });
  await edit('[Content_Types].xml', (xml) => xml.replace(/<Override PartName="\/ppt\/slides\/slide1\.xml"[^>]*>/, (part) => numbers.map((n) => part.replace('slide1.xml', `slide${n}.xml`)).join('')));
  await edit('ppt/_rels/presentation.xml.rels', (xml) => xml.replace(/<Relationship [^>]*slides\/slide1\.xml[^>]*>/, (part) => numbers.map((n) => part.replace('slide1.xml', `slide${n}.xml`).replace('rId2', `rId${100 + n}`)).join('')));
  await edit('ppt/presentation.xml', (xml) => xml.replace(/<p:sldId [^>]*>/, numbers.map((n) => `<p:sldId id="${255 + n}" r:id="rId${100 + n}"/>`).join('')));
  return zip.generateAsync({ type: 'nodebuffer' });
};

const wordFile = (lines) => new JSZip()
  .file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines.map((line) => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`)
  .generateAsync({ type: 'nodebuffer' });

await ensureFixtures(playwright.chromium);
const failures = [];
for (const engine of (process.env.ENGINE ?? 'chromium,webkit').split(',')) {
const browser = await playwright[engine].launch();
const context = await newContext(browser, { width: 1280, height: 900, phone: false }, { confirmLargeJobs: false, autoDownload: true });
const page = await context.newPage();
const check = async (name, run) => {
  try {
    await run();
    console.log(`PASS ${engine}: ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL ${engine}: ${name}\n     ${String(error.message).split('\n').slice(0, 12).join('\n     ')}`);
  }
};

/** Runs `job(tools, files)` in the page; a file arrives as a File, bytes come back as an array. */
const inPage = (job, files = [], extra = null) => Promise.race([page.evaluate(async ({ job, files, extra }) => {
  const tools = window.qa;
  const out = await (0, eval)(`(${job})`)(tools, files.map(({ name, base64 }) => new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name)), extra);
  return out instanceof Uint8Array ? [...out] : out;
}, { job: job.toString(), files: files.map(([name, bytes]) => ({ name, base64: Buffer.from(bytes).toString('base64') })), extra }), new Promise((_, stop) => setTimeout(() => stop(new Error('not finished after 40 s')), 40_000).unref())]);

const marksOf = async (qa, [file]) => qa.marks(new Uint8Array(await file.arrayBuffer()));

try {
  await page.goto(`${origin}/help`, { waitUntil: 'networkidle' });
  await page.evaluate(async () => {
    const [browserPdf, documentPdf, office, layout] = await Promise.all(['pdfBrowser', 'pdfDocument', 'officeDocument', 'docxLayoutExport'].map((name) => import(/* @vite-ignore */ `/services/${name}.ts`)));
    /** Where the red mark is in a picture, as the number of its page; null without one. */
    const markIn = (source, width, height) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: Math.round(600 * height / width) });
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let sum = 0;
      let count = 0;
      for (let at = 0; at < data.length; at += 4) if (data[at] > 180 && data[at + 1] < 90 && data[at + 2] < 90) { sum += (at / 4) % canvas.width; count += 1; }
      return count > 40 ? Math.abs(Math.round((sum / count / canvas.width - 0.1) / 0.06)) : null;
    };
    const markInFile = async (blob) => { const image = await createImageBitmap(blob); return markIn(image, image.width, image.height); };
    const drawn = async (bytes, scale, use) => {
      const pdf = await browserPdf.loadPDFDocument(new File([bytes], 'made.pdf'));
      const found = [];
      for (let number = 1; number <= pdf.numPages; number += 1) {
        const sheet = await pdf.getPage(number);
        const viewport = sheet.getViewport({ scale });
        const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
        await sheet.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
        found.push(use(canvas));
      }
      return found;
    };
    window.qa = { ...browserPdf, ...documentPdf, ...office, ...layout, markInFile, drawn, marks: (bytes) => drawn(bytes, 1, (canvas) => markIn(canvas, canvas.width, canvas.height)) };
  });

  await check('PowerPoint to PDF: slides that differ only near the bottom each keep their own page', async () => {
    const places = [0, 1, 2, 3, 3, 5, 6, 7, 8, 9, 10, 11, 12, 0];
    const made = Uint8Array.from(await inPage((qa, [file]) => qa.convertPptxToPdf(file, 'keep'), [['slides.pptx', await markedSlides(places)]]));
    assert.deepEqual(await inPage(marksOf, [['made.pdf', made]]), places);
    const pictures = (await PDFDocument.load(made)).context.enumerateIndirectObjects().filter(([, object]) => object.dict?.get(PDFName.of('Subtype')) === PDFName.of('Image'));
    assert.equal(pictures.length, new Set(places).size, 'a slide shown twice is stored once');
  });

  await check('pictures to PDF: each on its own page, and PNG files packed well', async () => {
    const made = Uint8Array.from(await inPage(async (qa, _, count) => {
      const files = [];
      for (let at = 0; at < count; at += 1) {
        const canvas = Object.assign(document.createElement('canvas'), { width: 900 - at * 25, height: 400 });
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
        for (let line = 0; line < 14; line += 1) { context.fillStyle = `rgb(${line * 5},${line * 9},120)`; context.fillText(`Line ${line} of picture ${at}: the quick brown fox jumps over the lazy dog`, 20, 20 + line * 18); }
        context.fillStyle = '#f00'; context.fillRect((0.1 + at * 0.06) * canvas.width - 14, 300, 28, 28);
        const type = at % 3 ? 'image/png' : 'image/jpeg';
        files.push(new File([await new Promise((done) => canvas.toBlob(done, type, 0.95))], `${at}.${type.slice(6)}`, { type }));
      }
      return qa.createPDFFromImages(files);
    }, [], PAGES));
    assert.deepEqual(await inPage(marksOf, [['made.pdf', made]]), all);
    for (const [, object] of (await PDFDocument.load(made)).context.enumerateIndirectObjects()) {
      if (object.dict?.get(PDFName.of('Subtype')) !== PDFName.of('Image') || object.dict.get(PDFName.of('Filter')) !== PDFName.of('FlateDecode')) continue;
      const best = deflateSync(inflateSync(object.contents)).length;
      assert.ok(object.contents.length < best * 1.3, `a PNG takes ${object.contents.length} bytes in place of ${best}`);
    }
  });

  const marked = await markedPdf(all, { text: true });
  await check('Compress as pictures: pages in order', async () => {
    assert.deepEqual(await inPage(async (qa, [file]) => qa.marks((await qa.compressPDFAdaptive(file, 'recommended', () => {}, undefined, true)).data), [['marked.pdf', marked]]), all);
  });

  await check('page grid: pages in order, and a second grid of very large pages is not kept waiting', async () => {
    const grid = async (qa, [file]) => Promise.all((await qa.getPdfPagePreviews(file, { scale: 0.4 })).map(async (shown) => qa.markInFile(await (await fetch(shown)).blob())));
    assert.deepEqual(await inPage(grid, [['marked.pdf', marked]]), all);
    const large = await markedPdf(all.slice(0, 8), { size: [9000, 6000] });
    for (let run = 0; run < 2; run += 1) await inPage(async (qa, [file]) => (await qa.getPdfPagePreviews(file, { scale: 1 })).length, [['large.pdf', large]]);
  });

  await check('Remove blank pages finds the blank ones', async () => {
    const pdf = await markedPdf([0, 1, null, 3, null, null, 6, 7, 8, null, 10, 11, 12, null]);
    assert.deepEqual(await inPage((qa, [file]) => qa.findBlankPages(file), [['blanks.pdf', pdf]]), [3, 5, 6, 10, 14]);
  });

  await check('Word to PDF: lines the bundled fonts cannot write stay in order', async () => {
    const lengths = [3, 9, 1, 7, 5, 11, 2, 8, 4, 10, 6, 12];
    const file = await wordFile(lengths.map((length) => Array(length).fill('தமிழ்').join(' ')));
    const widths = await inPage(async (qa, [docx]) => {
      const [rows] = await qa.drawn(await qa.convertDocxToPdf(docx), 1, (canvas) => {
        const { width, height } = canvas;
        const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
        const found = [];
        let widest = 0;
        for (let y = 0; y < height; y += 1) {
          let right = 0;
          for (let x = 0; x < width; x += 1) if (data[(y * width + x) * 4] < 120) right = x;
          if (right) widest = Math.max(widest, right); else if (widest) { found.push(widest); widest = 0; }
        }
        return found;
      });
      return rows;
    }, [['tamil.docx', file]]);
    const order = (values) => values.map((value) => values.filter((other) => other < value).length);
    assert.deepEqual(order(widths), order(lengths));
  });

  await check('PDF to Word, same layout: words and their colours page by page', async () => {
    const docx = await inPage(async (qa, [file]) => new Uint8Array(await (await qa.convertPDFToLayoutDocx(file)).arrayBuffer()), [['marked.pdf', marked]]);
    const xml = await (await JSZip.loadAsync(Uint8Array.from(docx))).file('word/document.xml').async('string');
    const words = [...xml.matchAll(/<w:color w:val="([0-9A-Fa-f]{6})"\/>(?:(?!<w:color).)*?<w:t[^>]*>([^<]*)<\/w:t>/gs)].map(([, colour, text]) => [text.trim(), parseInt(colour.slice(0, 2), 16)]);
    const found = words.filter(([text]) => /number \d+/.test(text)).map(([text, red]) => [Number(text.match(/\d+/)[0]), red]);
    assert.deepEqual(found.map(([number]) => number), all);
    for (const [number, red] of found) assert.ok(Math.abs(red - number / 20 * 255) < 40, `page ${number} has red ${red}`);
  });

  await check('PDF to Word, same layout: a poster after ordinary pages, twice, still finds room in memory', async () => {
    const poster = await markedPdf(all.slice(0, 9), { size: [595.28, 841.89], last: [2383.94, 3370.39], text: true });
    for (let run = 0; run < 2; run += 1) assert.ok(await inPage(async (qa, [file]) => (await qa.convertPDFToLayoutDocx(file)).size, [['poster.pdf', poster]]) > 1000);
  });

  await check('Extract text: a language that does not load says so and leaves no reader; then the pages come in order', async () => {
    const reading = await context.newPage();
    await reading.addInitScript(() => {
      const Real = Worker;
      window.readers = new Set();
      window.Worker = class extends Real {
        constructor(url, options) { super(url, options); if (String(url).startsWith('blob:')) window.readers.add(this); }
        terminate() { window.readers.delete(this); super.terminate(); }
      };
    });
    const language = '**/*.traineddata';
    await reading.route(language, (route) => route.abort());
    await reading.goto(`${origin}/ocr`, { waitUntil: 'networkidle' });
    const scanned = reading.getByRole('radio', { name: 'Scanned PDF', exact: true });
    if (!(await scanned.isVisible())) await openSlot(reading, /^How should we read this PDF/);
    await scanned.evaluate((input) => input.click());
    await closeEditor(reading);
    const scan = { name: 'scan.pdf', mimeType: 'application/pdf', buffer: await markedPdf(all.slice(0, 5), { text: true }) };
    await reading.locator('input[type=file]').first().setInputFiles(scan);
    await reading.getByText(/could not be read/i).first().waitFor({ timeout: 30_000 });
    await reading.waitForFunction(() => window.readers.size === 0, null, { timeout: 5000 });
    await reading.unroute(language);
    await reading.getByRole('button', { name: 'Try again', exact: true }).click();
    await reading.locator('.tk-ocr [data-peek-page]').nth(4).waitFor({ timeout: 60_000 });
    const words = await reading.locator('.tk-ocr').innerText() + await reading.locator('textarea').evaluateAll((boxes) => boxes.map((box) => box.value).join('\n'));
    assert.deepEqual([...new Set([...words.matchAll(/number (\d)/g)].map(([, number]) => Number(number)))], [0, 1, 2, 3, 4]);
    await reading.close();
  });

  await check('PDF to JPG: each picture in the ZIP has the name of its page', async () => {
    await page.goto(`${origin}/pdf-to-jpg`, { waitUntil: 'networkidle' });
    await page.locator('input[type=file]').first().setInputFiles({ name: 'marked.pdf', mimeType: 'application/pdf', buffer: marked });
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.locator('[data-run]').first().click()]);
    const zip = await JSZip.loadAsync(await readFile(await download.path()));
    const names = Object.keys(zip.files);
    assert.equal(names.length, PAGES);
    for (const name of names) {
      const found = await page.evaluate(async (base64) => {
        const image = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${base64}`)).blob());
        const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 400 });
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0, 600, 400);
        const { data } = context.getImageData(0, 370, 600, 1);
        const red = [];
        for (let x = 0; x < 600; x += 1) if (data[x * 4] > 180 && data[x * 4 + 1] < 90) red.push(x);
        return Math.round(((red[0] + red.at(-1)) / 2 / 600 - 0.1) / 0.06) + 1;
      }, await zip.file(name).async('base64'));
      assert.equal(Number(name.match(/(\d+)\.jpe?g$/)[1]), found, name);
    }
  });
} finally {
  await browser.close();
}
}
console.log(failures.length ? `${failures.length} failed` : 'all passed');
process.exit(failures.length ? 1 : 0);
