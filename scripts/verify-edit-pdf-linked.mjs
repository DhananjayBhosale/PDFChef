import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { PDFDocument, PDFName, StandardFonts, decodePDFRawStream, degrees, rgb } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const browser = await chromium.launch();
const out = process.env.PDF_CHEF_LINKED_OUT;
try {
  for (const scenario of ['same', 'later', 'grow', 'keyboard', 'shrink', 'conflict', 'phone', 'accessible']) {
    const nextPage = ['later', 'conflict'].includes(scenario);
    const phone = scenario === 'phone';
    const doc = await PDFDocument.create();
    const source = doc.addPage([460, 420]);
    if (scenario === 'later') {
      const font = await doc.embedFont(StandardFonts.Helvetica);
      source.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F: font.ref } }));
      source.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(
        '/P << /MCID 0 >> BDC BT /F 14 Tf 40 340 Td (Old heading) Tj ET EMC')));
    } else source.drawText('Old heading', { x: 40, y: 340, size: 14 });
    source.drawText('Keep this line', { x: 40, y: 270, size: 14 });
    const target = nextPage ? doc.addPage([460, 420]) : source;
    if (scenario === 'later') {
      target.setSize(600, 600);
      target.setCropBox(40, 80, 460, 420);
      target.drawText('Side note', { x: 480, y: 200, size: 12, rotate: degrees(90) });
    }
    if (scenario === 'conflict') target.drawText('Page two text', { x: 40, y: 380, size: 14 });
    target.drawRectangle({ x: scenario === 'later' ? 90 : 50, y: scenario === 'later' ? 277 : 197, width: 90, height: 20, color: rgb(0, 0.4, 0.9) });
    const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1250, height: 850 } });
    page.setDefaultTimeout(30000);
    page.on('pageerror', e => console.log(e.message));
    page.on('console', m => { if (/refused|failed/i.test(m.text())) console.log(m.text()); });
    await page.addInitScript(() => localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({
      autoDownload: false, keepLocalHistory: false, confirmLargeJobs: false, onboardingComplete: true,
    })));
    await page.goto((process.env.PDF_CHEF_URL ?? 'http://127.0.0.1:4480') + '/edit');
    await page.locator('input[type=file][accept=".pdf"]').setInputFiles({ name: 'flow.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });
    await page.evaluate(() => window.addEventListener('pdfchef:output-ready', async event => {
      window.result = Array.from(new Uint8Array(await event.detail.blob.arrayBuffer()));
    }));
    const block = page.getByTestId('pdf-text-block').filter({ hasText: 'Old heading' });
    const field = page.getByTestId('pdf-paragraph-field');
    if (scenario === 'accessible') await page.getByRole('button', { name: 'Add rectangle', exact: true }).first().click();
    if (phone) {
      await block.tap();
      await field.evaluate(el => { el.focus(); el.select(); });
    } else {
      await block.click();
      await block.evaluate(el => getSelection().selectAllChildren(el));
    }
    const button = name => page.getByRole('button', { name }).first();
    const heading = 'Start here and keep the whole first row';
    await page.keyboard.insertText(heading);
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('Continue with the next sentence');
    if (scenario === 'later') {
      for (const row of ['Second continuation', 'Last sentence']) {
        await page.keyboard.press('Enter');
        await page.keyboard.insertText(row);
      }
    }
    if (phone) await field.blur();
    await button('Link overflow').click();
    if (nextPage) await button(/Next page/).click();
    const placement = page.getByTestId('pdf-placement-target');
    await placement.waitFor();
    const select = async (x, y) => {
      const rect = await placement.boundingBox();
      await placement.click({ position: { x: x * rect.width / 460, y: y * rect.height / 420 } });
    };
    // On this page only the newly typed first row covers x=135. On the
    // following page the blue rectangle marks a different occupied region.
    if (nextPage) await select(53, 206);
    else await select(135, 70);
    await page.getByRole('alert').filter({ hasText: /larger empty/ }).waitFor();
    assert.ok(await placement.isVisible());
    if (scenario === 'accessible') {
      const fromTop = page.getByRole('slider', { name: 'Link position from the top' });
      await fromTop.focus();
      for (let i = 0; i < 6; i++) await fromTop.press('PageUp');
      await placement.evaluate(el => el.click()); // Non-pointer assistive activation.
      await placement.waitFor({ state: 'detached' });
      await button('Done').click();
    } else if (scenario === 'keyboard') {
      await page.keyboard.press('Escape');
      await placement.waitFor({ state: 'detached' });
      assert.equal(await page.getByRole('alert').count(), 0);
      await page.getByTestId('pdf-text-block').filter({ hasText: 'Start here' }).click();
      await button('Link overflow').click();
      await placement.focus();
      await page.keyboard.press('Enter'); // Above the source.
      await page.getByRole('alert').filter({ hasText: /larger empty/ }).waitFor();
      for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowDown');
      await page.keyboard.press('Enter');
      await placement.waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.activeElement?.dataset.blockId);
      await button('Done').click();
    } else if (phone) {
      const r = await placement.boundingBox();
      await page.touchscreen.tap(r.x + 60 * r.width / 460, r.y + 280 * r.height / 420);
    } else await select(60, scenario === 'grow' ? 388 : 280);
    const preview = page.getByTestId('pdf-flow-preview');
    await preview.waitFor();
    assert.ok((await preview.textContent()).startsWith('Continue with the next sentence'));
    await button(/^Undo/).click();
    await preview.waitFor({ state: 'detached' });
    await button(/^Redo/).click();
    await preview.waitFor();
    if (scenario === 'conflict' || scenario === 'shrink') {
      const conflict = scenario === 'conflict';
      const block = page.getByTestId('pdf-text-block').filter({ hasText: conflict ? 'Page two text' : 'Start here' });
      await block.click();
      await block.evaluate(el => getSelection().selectAllChildren(el));
      await page.keyboard.insertText(conflict ? 'Page two edited' : 'Short');
      await button('Done').click();
      if (conflict) {
        await page.getByRole('alert').filter({ hasText: /could not be saved together/ }).waitFor();
        await button(/Show it/).click();
        await button(/Unlink overflow.*page 2/).waitFor();
        console.log('PASS warning before saving, source navigation and destination label');
        await page.close();
        continue;
      }
      await preview.waitFor({ state: 'detached' });
    }
    if (scenario === 'later') {
      await button(/Previous page/).click();
      await button('Add rectangle').click();
    }
    if (scenario === 'grow') {
      const source = page.getByTestId('pdf-text-block').filter({ hasText: 'Start here' });
      await source.click();
      await source.evaluate(el => getSelection().selectAllChildren(el));
      const longer = 'The first row stays in place while the remaining words need much more room than the box has above the bottom of the page. The last word must survive.';
      await page.keyboard.insertText(longer);
      await button('Done').click();
      await page.waitForFunction(() => document.querySelector('[data-testid="pdf-flow-preview"]')?.textContent.includes('survive'));
      await button(/^Save/).click();
      await page.getByRole('alert').filter({ hasText: 'could not be saved together' }).waitFor();
      assert.equal(await page.evaluate(() => window.result), undefined);
      const all = await page.locator('[data-testid="pdf-block-preview"] text, [data-testid="pdf-flow-preview"] text').allTextContents();
      assert.equal(all.join(' ').replace(/\s+/g, ' '), longer);
      console.log('PASS automatic wrapping, outgrown destination, no partial output, entire paragraph retained');
      await page.close();
      continue;
    }
    if (out) await page.screenshot({ path: out + '/linked-' + Number(nextPage) + '.png' });
    await button(/^Save/).click();
    await page.waitForFunction(() => window.result || document.querySelector('[role=alert]'));
    assert.ok(await page.evaluate(() => window.result), (await page.getByRole('alert').allTextContents()).join(' '));
    const data = Uint8Array.from(await page.evaluate(() => window.result));
    if (out) writeFileSync(out + '/linked-' + Number(nextPage) + '.pdf', data);
    if (scenario === 'later') {
      const copy = await PDFDocument.load(data);
      const content = copy.getPage(0).node.Contents().asArray().map(ref =>
        Buffer.from(decodePDFRawStream(copy.context.lookup(ref)).decode()).toString('latin1')).join('\n');
      assert.equal(content.match(/\/MCID 0\b/g)?.length, 1);
      assert.match(content, /\/MCID 0[\s\S]*?Tj[\s\S]*?EMC[\s\S]*? RG/);
    }
    const job = pdfjs.getDocument({ data, verbosity: 0 });
    try {
      const saved = await job.promise;
      const words = [];
      for (let n = 1; n <= saved.numPages; n++) {
        const items = (await (await saved.getPage(n)).getTextContent()).items.filter(i => i.str?.trim());
        for (const item of items) words.push([n, item.str, Math.round(item.transform[4]), Math.round(item.transform[5])]);
      }
      console.log(words);
      const expected = scenario === 'shrink' ? ['Keep this line', 'Short']
        : ['Keep this line', heading, ...(nextPage ? ['Side note'] : []), 'Continue with the next sentence',
          ...(nextPage ? ['Second continuation', 'Last sentence'] : [])];
      assert.deepEqual(words.map(([, str]) => str), expected);
      if (scenario !== 'shrink') {
        const [n, , x, y] = words[nextPage ? 3 : 2];
        const [left, baseline] = nextPage ? [100, 206] : ['keyboard', 'accessible'].includes(scenario) ? [46, 112] : [60, 126];
        assert.equal(n, nextPage ? 2 : 1);
        assert.ok(Math.abs(x - left) < 2 && Math.abs(y - baseline) < 2);
      }
      console.log('PASS', scenario);
    } finally { await job.destroy(); }
    await page.close();
  }
} finally { await browser.close(); }
