import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import JSZip from 'jszip';

// Audit, 25 Dec 2026: Sign PDF kept showing the old document after another was dropped, Add stamp
// could do nothing, and Word text was printed twice. Needs the Vite dev server (source modules).
const baseUrl = process.env.PDF_CHEF_URL || 'http://127.0.0.1:3000';
const outputDir = process.env.PDF_CHEF_OUTPUT || 'output/sign-replace-word-text';
await fs.mkdir(outputDir, { recursive: true });

const coloured = async (color, pages, size, heavy = 0) => {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < pages; index += 1) {
    const page = pdf.addPage(size);
    page.drawRectangle({ x: 0, y: 0, width: size[0], height: size[1], color });
    if (heavy && index === 0) {
      const dots = Array.from({ length: heavy }, (_, at) => `${at % size[0]} ${at % size[1]} 0.5 0.5 re f`).join('\n');
      page.node.addContentStream(pdf.context.register(pdf.context.flateStream(dots)));
    }
  }
  return Buffer.from(await pdf.save());
};
const red = await coloured(rgb(1, 0, 0), 3, [400, 500]);
const slowRed = await coloured(rgb(1, 0, 0), 3, [400, 500], 400_000);
const blue = await coloured(rgb(0, 0, 1), 2, [500, 400]);
const asFile = (name, buffer) => ({ name, mimeType: 'application/pdf', buffer });

const browser = await chromium.launch({ headless: true });
const failures = [];
const check = async (name, run) => {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await page.addInitScript(() => {
    delete window.showSaveFilePicker;
    localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({
      autoDownload: true, keepLocalHistory: false, confirmLargeJobs: false, onboardingComplete: true,
    }));
    // A file named "late-…" is read slowly, as from a cloud folder.
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function arrayBuffer() {
      if (this.name?.startsWith('late-')) await new Promise((resolve) => setTimeout(resolve, 2500));
      return read.call(this);
    };
    const readFile = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function readAsArrayBuffer(file) {
      if (file.name?.startsWith('late-')) setTimeout(() => readFile.call(this, file), 2500);
      else readFile.call(this, file);
    };
  });
  try {
    await run(page);
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}: ${String(error?.message ?? error).split('\n').slice(0, 3).join(' | ')}`);
    await page.screenshot({ path: path.join(outputDir, `fail-${name.replace(/\W+/g, '-')}.png`) }).catch(() => undefined);
  } finally {
    await page.close();
  }
};

const open = async (page, file) => {
  await page.goto(`${baseUrl}/sign`);
  await page.locator('input[type=file]').first().setInputFiles(file);
};
const drop = (page, { name, buffer }) => page.evaluate(({ name, bytes }) => {
  const data = new DataTransfer();
  data.items.add(new File([new Uint8Array(bytes)], name, { type: 'application/pdf' }));
  document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
}, { name, bytes: [...buffer] });
const pageColour = (page) => page.evaluate(() => {
  const canvas = document.querySelector('[data-testid="pdf-zoom-viewport"] canvas');
  if (!canvas?.width) return '';
  const [r, g, b] = canvas.getContext('2d').getImageData(Math.floor(canvas.width / 4), Math.floor(canvas.height / 4), 1, 1).data;
  return r > 200 && b < 60 ? 'red' : b > 200 && r < 60 ? 'blue' : `${r},${g},${b}`;
});
const waitForColour = async (page, wanted) => {
  for (let tries = 0; tries < 40 && await pageColour(page) !== wanted; tries += 1) await page.waitForTimeout(200);
  assert.equal(await pageColour(page), wanted, 'the page on screen');
};
const stamps = (page) => page.locator('[data-stamp-id]');
const addTyped = async (page, text) => {
  await page.getByRole('button', { name: 'Add signature' }).click();
  await page.getByRole('radio', { name: 'Type', exact: true }).click();
  await page.getByLabel('Signature text', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Add stamp', exact: true }).click();
};
const pager = (page, text) => page.getByText(text, { exact: true }).first().waitFor({ timeout: 5000 });

try {
  await check('dropping PDF B shows, counts and signs B, without the stamps of A', async (page) => {
    await open(page, asFile('a.pdf', red));
    await waitForColour(page, 'red');
    await addTyped(page, 'First');
    await stamps(page).first().waitFor();
    await drop(page, asFile('b.pdf', blue));
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await page.getByText('b.pdf').first().waitFor();
    await waitForColour(page, 'blue');
    assert.equal(await stamps(page).count(), 0, 'no stamp moves from A to B');
    assert.match(await page.locator('.tk-sign').innerText(), /Page 1 \/ 2/);
    await addTyped(page, 'Second');
    await stamps(page).first().waitFor();
    await page.screenshot({ path: path.join(outputDir, 'sign-after-drop.png') });
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const saved = path.join(outputDir, 'signed-b.pdf');
    await (await download).saveAs(saved);
    const signed = await PDFDocument.load(await fs.readFile(saved));
    assert.equal(signed.getPageCount(), 2);
    assert.equal(signed.getPage(0).getWidth(), 500);
    const images = signed.getPages().map((item) => item.node.Resources()?.lookup(PDFName.of('XObject'))?.keys().length ?? 0);
    assert.deepEqual(images, [1, 0], 'one stamp, on the page it was placed on');
  });

  await check('Cancel at the question keeps A and its stamp', async (page) => {
    await open(page, asFile('a.pdf', red));
    await waitForColour(page, 'red');
    await addTyped(page, 'First');
    await stamps(page).first().waitFor();
    await drop(page, asFile('b.pdf', blue));
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(await stamps(page).count(), 1);
    assert.equal(await pageColour(page), 'red');
  });

  await check('a page of A still being drawn never lands on B', async (page) => {
    await open(page, asFile('a.pdf', slowRed));
    await page.getByText('a.pdf').first().waitFor();
    await drop(page, asFile('b.pdf', blue));
    await page.getByText('b.pdf').first().waitFor();
    await waitForColour(page, 'blue');
    await page.waitForTimeout(2500);
    assert.equal(await pageColour(page), 'blue');
  });

  await check('of two quick picks the last one opens', async (page) => {
    await open(page, asFile('late-a.pdf', red));
    await page.locator('input[type=file]').first().setInputFiles(asFile('b.pdf', blue));
    await page.getByText('b.pdf').first().waitFor();
    await waitForColour(page, 'blue');
    await page.waitForTimeout(3000);
    assert.equal(await page.getByText('late-a.pdf').count(), 0);
    assert.equal(await pageColour(page), 'blue');
  });

  await check('Add stamp with no ink says why', async (page) => {
    await open(page, asFile('a.pdf', red));
    await waitForColour(page, 'red');
    await addTyped(page, '\u200b');
    const alert = page.getByRole('dialog').getByRole('alert');
    await alert.waitFor({ timeout: 4000 });
    assert.equal(await alert.innerText(), 'Unable to use this signature image.');
    await page.screenshot({ path: path.join(outputDir, 'add-stamp-no-ink.png') });
    await page.getByLabel('Signature text', { exact: true }).fill('Name');
    await page.getByRole('button', { name: 'Add stamp', exact: true }).click();
    await stamps(page).first().waitFor();
  });

  await check('of two quick signature pictures the last one is used', async (page) => {
    await open(page, asFile('a.pdf', red));
    await waitForColour(page, 'red');
    await page.getByRole('button', { name: 'Add signature' }).click();
    await page.getByRole('radio', { name: 'Upload', exact: true }).click();
    const picture = (name, colour, width) => page.evaluate(({ name, colour, width }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = 100;
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff'; context.fillRect(0, 0, width, 100);
      context.fillStyle = colour; context.fillRect(20, 40, width - 40, 20);
      return new Promise((resolve) => canvas.toBlob(async (blob) => {
        const input = document.querySelector('[role=dialog] input[type=file]');
        const data = new DataTransfer();
        data.items.add(new File([await blob.arrayBuffer()], name, { type: 'image/png' }));
        input.files = data.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        resolve();
      }));
    }, { name, colour, width });
    // The first picture takes long to read.
    await page.evaluate(() => {
      const decode = window.createImageBitmap;
      window.createImageBitmap = async (source, ...rest) => {
        if (source.name === 'slow.png') await new Promise((resolve) => setTimeout(resolve, 2000));
        return decode(source, ...rest);
      };
    });
    await picture('slow.png', '#000', 200);
    await picture('last.png', '#000', 600);
    await page.waitForTimeout(3500);
    await page.getByRole('button', { name: 'Add stamp', exact: true }).click();
    const stamp = stamps(page).first().locator('img');
    await stamp.waitFor();
    const width = await stamp.evaluate((image) => image.naturalWidth / image.naturalHeight);
    assert.ok(width > 7, `the wide picture is the stamp, not the slow one (${width})`);
  });

  await check('Word to PDF leaves out deleted tabs, page breaks and tab stops', async (page) => {
    const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const mark = 'w:id="1" w:author="QA" w:date="2026-01-01T00:00:00Z"';
    const zip = new JSZip();
    zip.file('word/document.xml', `<w:document xmlns:w="${w}"><w:body>
      <w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/><w:tab w:val="left" w:pos="1440"/></w:tabs></w:pPr><w:r><w:t>One</w:t><w:tab/><w:t>two</w:t></w:r></w:p>
      <w:p><w:r><w:t>Before</w:t></w:r><w:del ${mark}><w:r><w:tab/><w:delText>gone</w:delText><w:br w:type="page"/></w:r></w:del><w:r><w:t> after.</w:t></w:r></w:p>
      <w:p><w:pPr><w:rPr><w:del ${mark}/></w:rPr></w:pPr><w:del ${mark}><w:r><w:delText>A deleted paragraph.</w:delText></w:r></w:del></w:p>
      <w:p><w:r><w:t>Last.</w:t></w:r></w:p></w:body></w:document>`);
    const bytes = [...await zip.generateAsync({ type: 'uint8array' })];
    await page.goto(baseUrl);
    const blocks = await page.evaluate(async (bytes) => {
      const { extractDocxBlocks } = await import('/services/officeDocument.ts');
      return (await extractDocxBlocks(new File([new Uint8Array(bytes)], 'deleted.docx'))).map((block) => [block.text, Boolean(block.breakAfter)]);
    }, bytes);
    assert.deepEqual(blocks, [['One\ttwo', false], ['Before after.', false], ['Last.', false]]);
  });

  await check('PDF to Word keeps turned text in the picture and slanted text as italics', async (page) => {
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([400, 300]);
    const font = await pdf.embedFont(StandardFonts.HelveticaBold);
    sheet.node.setFontDictionary(PDFName.of('F1'), font.ref);
    // Level text, text turned 90 degrees (once on the page, once inside a form) and text leaning over.
    const form = pdf.context.register(pdf.context.stream('BT /F1 24 Tf 1 0 0 1 0 0 Tm (Side) Tj ET', {
      Type: 'XObject', Subtype: 'Form', BBox: [-10, -10, 100, 40], Matrix: [0, 1, -1, 0, 380, 100], Resources: { Font: { F1: font.ref } },
    }));
    sheet.node.newXObjectDictionary?.();
    sheet.node.setXObject(PDFName.of('X1'), form);
    sheet.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream(
      'BT /F1 24 Tf 60 250 Td (Level words) Tj ET q 0 1 -1 0 40 60 cm BT /F1 24 Tf (Turned) Tj ET Q BT /F1 24 Tf 1 0 0.3 1 60 150 Tm (Leaning) Tj ET /X1 Do')));
    await page.goto(baseUrl);
    const { docx, inked } = await page.evaluate(async (bytes) => {
      const { convertPDFToLayoutDocx } = await import('/services/docxLayoutExport.ts');
      const blob = await convertPDFToLayoutDocx(new File([new Uint8Array(bytes)], 'page.pdf', { type: 'application/pdf' }));
      const { default: JSZip } = await import('/node_modules/.vite/deps/jszip.js').catch(() => import('/@id/jszip'));
      const zip = await JSZip.loadAsync(await blob.arrayBuffer());
      const picture = await createImageBitmap(await zip.file('word/media/page1.jpg').async('blob'));
      const canvas = new OffscreenCanvas(picture.width, picture.height);
      const context = canvas.getContext('2d');
      context.drawImage(picture, 0, 0);
      const scale = picture.width / 400;
      const inked = ([x, y, w, h]) => {
        const { data } = context.getImageData(x * scale, y * scale, w * scale, h * scale);
        let count = 0;
        for (let at = 0; at < data.length; at += 4) if (data[at] < 150) count += 1;
        return count;
      };
      return { docx: await zip.file('word/document.xml').async('string'), inked: { turned: inked([15, 130, 35, 115]), form: inked([350, 120, 45, 90]), level: inked([55, 20, 200, 40]), leaning: inked([55, 120, 160, 45]) } };
    }, [...await pdf.save()]);
    assert.ok(inked.turned > 400 && inked.form > 200, `turned text is in the picture ${JSON.stringify(inked)}`);
    assert.deepEqual([inked.level, inked.leaning], [0, 0], 'level text is not');
    assert.match(docx, /Level words/);
    assert.match(docx, /<w:i\/>(?:(?!<\/w:r>).)*Leaning/, 'leaning text is italic');
    assert.doesNotMatch(docx, /Turned|Side/);
  });

  await check('Word to PDF prints moved text only at its new place', async (page) => {
    const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const mark = 'w:id="1" w:author="QA" w:date="2026-01-01T00:00:00Z"';
    const zip = new JSZip();
    zip.file('word/document.xml', `<w:document xmlns:w="${w}"><w:body>
      <w:p><w:r><w:t>First. </w:t></w:r><w:moveFrom ${mark}><w:r><w:t>Moved words.</w:t></w:r></w:moveFrom><w:r><w:t>Second.</w:t></w:r></w:p>
      <w:p><w:pPr><w:rPr><w:moveFrom ${mark}/></w:rPr></w:pPr><w:moveFrom ${mark}><w:r><w:t>Moved paragraph.</w:t></w:r></w:moveFrom></w:p>
      <w:p><w:moveTo ${mark}><w:r><w:t>Moved words.</w:t></w:r></w:moveTo></w:p>
      <w:p><w:pPr><w:rPr><w:moveTo ${mark}/></w:rPr></w:pPr><w:moveTo ${mark}><w:r><w:t>Moved paragraph.</w:t></w:r></w:moveTo></w:p>
      <w:p/><w:p><w:r><w:t>Last.</w:t></w:r></w:p></w:body></w:document>`);
    const bytes = [...await zip.generateAsync({ type: 'uint8array' })];
    await page.goto(baseUrl);
    const texts = await page.evaluate(async (bytes) => {
      const { extractDocxBlocks } = await import('/services/officeDocument.ts');
      return (await extractDocxBlocks(new File([new Uint8Array(bytes)], 'moved.docx'))).map((block) => block.text);
    }, bytes);
    assert.deepEqual(texts, ['First. Second.', 'Moved words.', 'Moved paragraph.', '', 'Last.']);
  });

  for (const [name, extra] of [
    ['a readable page', ''],
    // An inline picture in a filter the text remover cannot measure: it leaves the whole page as it was.
    ['a page the text remover cannot read', '\nq 40 0 0 40 40 40 cm BI /W 2 /H 2 /CS /G /BPC 8 /F /RL ID \x03\x00\x80\x80\x00\x80 EI Q'],
  ]) {
    await check(`PDF to Word shows the text once: ${name}`, async (page) => {
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([400, 300]);
      sheet.node.setFontDictionary(PDFName.of('F1'), (await pdf.embedFont(StandardFonts.HelveticaBold)).ref);
      sheet.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream(
        `q 0 0 1 rg 40 200 100 60 re f Q BT /F1 30 Tf 1 0 0 rg 40 120 Td (Only once) Tj ET${extra}`)));
      await page.goto(baseUrl);
      const { docx, dark, box } = await page.evaluate(async (bytes) => {
        const { convertPDFToLayoutDocx } = await import('/services/docxLayoutExport.ts');
        const blob = await convertPDFToLayoutDocx(new File([new Uint8Array(bytes)], 'page.pdf', { type: 'application/pdf' }));
        const { default: JSZip } = await import('/node_modules/.vite/deps/jszip.js').catch(() => import('/@id/jszip'));
        const zip = await JSZip.loadAsync(await blob.arrayBuffer());
        const picture = await createImageBitmap(await zip.file('word/media/page1.jpg').async('blob'));
        const canvas = new OffscreenCanvas(picture.width, picture.height);
        const context = canvas.getContext('2d');
        context.drawImage(picture, 0, 0);
        const scale = picture.width / 400;
        const inked = (x, y, w, h) => {
          const { data } = context.getImageData(x * scale, y * scale, w * scale, h * scale);
          let count = 0;
          for (let at = 0; at < data.length; at += 4) if (Math.min(data[at], data[at + 1], data[at + 2]) < 150) count += 1;
          return count;
        };
        return { docx: await zip.file('word/document.xml').async('string'), dark: inked(38, 145, 200, 45), box: inked(50, 50, 80, 40) };
      }, [...await pdf.save()]);
      assert.equal(docx.split('Only once').length - 1, 1, 'editable text');
      assert.equal(dark, 0, 'the picture behind it has no text');
      assert.ok(box > 1000, 'the drawing stays in the picture');
      assert.match(docx, /w:color w:val="F[0-9A-F]0[0-9A-F]0[0-9A-F]"/, 'the text keeps its red');
    });
  }
} finally {
  await browser.close();
}
if (failures.length) {
  console.log(`${failures.length} failed`);
  process.exitCode = 1;
}
